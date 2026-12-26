"""A size limit on the whole request of a picture upload, enforced while the body is being read.

The file's own limit is checked after it has arrived; this stops an oversized body early, with or
without a Content-Length. Only the upload routes use it: GitHub webhooks are larger.
"""

from fastapi import HTTPException, Request
from fastapi.routing import APIRoute

# A 10 MB file plus the multipart wrapping around it.
MAX_UPLOAD_REQUEST_BYTES = 11 * 1024 * 1024


class PictureUploadRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def limited(request: Request):
            declared = request.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > MAX_UPLOAD_REQUEST_BYTES:
                raise _too_large()
            received = 0

            async def receive():
                nonlocal received
                message = await request.receive()
                received += len(message.get("body", b""))
                if received > MAX_UPLOAD_REQUEST_BYTES:
                    raise _too_large()
                return message

            return await handle(Request(request.scope, receive))

        return limited


def _too_large() -> HTTPException:
    # Closing the connection is what keeps the server from reading the rest of the body.
    return HTTPException(
        status_code=413,
        detail="Pictures must be 10 MB or smaller.",
        headers={"Connection": "close"},
    )
