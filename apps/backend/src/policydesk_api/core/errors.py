from fastapi import HTTPException


class CodedError(HTTPException):
    """A refusal whose body also carries a stable code for the app."""

    def __init__(self, status_code: int, code: str, detail: str) -> None:
        super().__init__(status_code=status_code, detail=detail)
        self.code = code
