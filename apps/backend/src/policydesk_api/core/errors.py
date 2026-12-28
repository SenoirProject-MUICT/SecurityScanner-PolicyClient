from fastapi import HTTPException


class CodedError(HTTPException):
    """A refusal whose body also carries a stable code for the app."""

    def __init__(
        self,
        status_code: int,
        code: str,
        detail: str,
        *,
        url: str | None = None,
        retry_after: int | None = None,
    ) -> None:
        headers = {"Retry-After": str(retry_after)} if retry_after else None
        super().__init__(status_code=status_code, detail=detail, headers=headers)
        self.code = code
        self.url = url  # where on GitHub the person can put it right
