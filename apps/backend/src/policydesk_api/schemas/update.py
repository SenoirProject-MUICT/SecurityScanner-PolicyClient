from pydantic import BaseModel, Field


class StartUpdateInput(BaseModel):
    version: str = Field(pattern=r"^v(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$")
