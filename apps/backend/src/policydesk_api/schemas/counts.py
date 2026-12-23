"""Totals shown on list tabs, counted by the database rather than from a loaded page."""

from pydantic import BaseModel


class ReviewRequestCounts(BaseModel):
    merged: int


class ScanReviewCounts(BaseModel):
    completed: int
