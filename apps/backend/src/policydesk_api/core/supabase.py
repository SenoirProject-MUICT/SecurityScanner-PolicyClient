from functools import lru_cache, partial

from policydesk_api.core.audit_actor import add_actor_header
from policydesk_api.core.config import get_settings
from supabase import Client, ClientOptions, create_client


def create_user_client(access_token: str) -> Client:
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise RuntimeError("Supabase URL and anon key are required by the API.")
    client = create_client(
        settings.supabase_url,
        settings.supabase_anon_key,
        options=ClientOptions(auto_refresh_token=False, persist_session=False),
    )
    client.postgrest.auth(access_token)
    return client


class _ServiceClient(Client):
    """The service-role client, which names the actor on every database request (see audit_actor).

    The hook is added where the database client is built, because supabase-py builds a new one after
    an auth event.
    """

    @staticmethod
    def _init_postgrest_client(*args, **kwargs):
        postgrest = Client._init_postgrest_client(*args, **kwargs)
        session = postgrest.session
        session.event_hooks["request"].append(partial(add_actor_header, home=session.base_url))
        return postgrest


@lru_cache
def get_admin_client(*, session_check: bool = False) -> Client:
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_service_role_key:
        raise RuntimeError(
            "Supabase URL and service role key are required for workspace administration."
        )
    # Cache a separate pool for the lookup on every authenticated request.
    options = ClientOptions(auto_refresh_token=False, persist_session=False)
    if session_check:
        options.postgrest_client_timeout = 3
    return _ServiceClient.create(
        settings.supabase_url,
        settings.supabase_service_role_key,
        options=options,
    )
