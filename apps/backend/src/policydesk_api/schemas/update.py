from pydantic import BaseModel, Field


class StartUpdateInput(BaseModel):
    version: str = Field(pattern=r"^v\d{1,6}\.\d{1,6}\.\d{1,6}$")
