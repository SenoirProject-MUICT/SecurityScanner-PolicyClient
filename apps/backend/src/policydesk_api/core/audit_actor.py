"""Who is acting in the current request, for the workspace audit log.

The server writes with the service role, so the database cannot see the signed-in person. A request made
with that role carries ``x-zentra-actor`` once the actor is known: one ASCII JSON object,
``{"kind", "user_id", "request_id"}``. ``kind`` is ``user``, ``webhook``, ``system`` or ``api_key``;
``user_id`` is null unless it is a person; ``request_id`` is made by this server, never taken from the
caller. No name is sent: the database reads it from the membership or profile. A GitHub change can also
carry ``delivery_id`` (the webhook that caused it) and ``approved_by`` (the GitHub login that approved an
installation).

Two keys are added only when there is something to say: ``api_key_id`` when the caller is an API key,
and ``has_note`` when a policy step came with, or without, a note (the note itself is not sent).

No header means unknown. The database may believe the header only when the role is ``service_role``: a
browser can send the same header with its own token.

One ``Actor`` is created per request by the HTTP middleware and then filled in once the caller is
proven. It is changed in place on purpose: sync dependencies and routes run in worker threads with a
*copy* of the context, where setting a context variable would be lost. Only ``actor_scope`` sets the
variable, so nothing can leave an actor behind in a reused thread. A plain thread gets no copy, so what
it writes is ``unknown``.
"""

import json
from collections.abc import Generator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Literal

import httpx

ACTOR_HEADER = "x-zentra-actor"

ActorKind = Literal["user", "webhook", "system", "api_key"]


@dataclass
class Actor:
    request_id: str | None = None
    kind: ActorKind | None = None  # None until the caller is proven
    user_id: str | None = None
    delivery_id: str | None = None
    approved_by: str | None = None
    api_key_id: str | None = None
    has_note: bool | None = None


_current: ContextVar[Actor | None] = ContextVar("zentra_actor", default=None)


@contextmanager
def actor_scope(request_id: str | None = None, kind: ActorKind | None = None) -> Generator[None]:
    """One actor for one request or one job."""
    token = _current.set(Actor(request_id, kind))
    try:
        yield
    finally:
        _current.reset(token)


def record_user(user_id: str) -> None:
    """Call only once the caller is proven to be this person."""
    if actor := _current.get():
        actor.kind, actor.user_id = "user", user_id


def record_webhook() -> None:
    """Call only once a webhook's signature is verified. The log shows it as GitHub."""
    if actor := _current.get():
        actor.kind, actor.user_id = "webhook", None


def record_delivery_id(delivery_id: str) -> None:
    """Which GitHub webhook the changes that follow come from."""
    if actor := _current.get():
        actor.delivery_id = delivery_id


def record_approver(login: str | None) -> None:
    """The GitHub login that approved the installation about to be connected."""
    if actor := _current.get():
        actor.approved_by = login


def record_api_key(key_id: str) -> None:
    """Call only once the key is proven and allowed to do what it asked."""
    if actor := _current.get():
        actor.kind, actor.user_id, actor.api_key_id = "api_key", None, key_id


def record_note(note: str | None) -> None:
    """Whether the person wrote a note with the policy step this request takes."""
    if actor := _current.get():
        actor.has_note = bool((note or "").strip())


def add_actor_header(request: httpx.Request, *, home: httpx.URL) -> None:
    """Request hook for the service-role client. Any value already there is replaced or removed.

    ``home`` is the configured Supabase. The client follows redirects and this runs on every hop, so
    the header is added only for the same scheme, host and port.
    """
    request.headers.pop(ACTOR_HEADER, None)
    actor = _current.get()
    if actor and actor.kind and _origin(request.url) == _origin(home):
        value = {"kind": actor.kind, "user_id": actor.user_id, "request_id": actor.request_id}
        if actor.api_key_id is not None:
            value["api_key_id"] = actor.api_key_id
        if actor.has_note is not None:
            value["has_note"] = actor.has_note
        # The delivery ID comes from an unsigned header, so its length is not trusted.
        for key, extra in (("delivery_id", actor.delivery_id), ("approved_by", actor.approved_by)):
            if extra:
                value[key] = extra[:80]
        request.headers[ACTOR_HEADER] = json.dumps(value, separators=(",", ":"))


def _origin(url: httpx.URL) -> tuple[str, str, int | None]:
    return url.scheme, url.host, url.port
