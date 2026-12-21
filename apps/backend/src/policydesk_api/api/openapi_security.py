"""Security schemes for the OpenAPI document. They only describe the credentials: the checks
themselves live in ``api_key_auth`` and ``dependencies``. Both read the same ``Authorization:
Bearer`` header and never reject a request (``auto_error=False``)."""

from fastapi.security import HTTPBearer

workspace_api_key = HTTPBearer(
    scheme_name="WorkspaceApiKey",
    bearerFormat="pdk_live_<43 characters>",
    description=(
        "A workspace API key, created by an owner or security admin on the API keys page. "
        "Send it as `Authorization: Bearer pdk_live_...` over HTTPS. A key belongs to one "
        "workspace and holds one kind of scope: `policies:read` or `scanner:policies:read`."
    ),
    auto_error=False,
)

user_session = HTTPBearer(
    scheme_name="UserSession",
    bearerFormat="JWT",
    description="The signed-in user's access token, as used by the web app.",
    auto_error=False,
)
