"""KAN-159 delete my account API routes (under /auth so they inherit no-store and redaction)."""

from typing import Annotated

from fastapi import APIRouter, Header, HTTPException

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.account_deletion import (
    AccountDeletionAcceptInput,
    AccountDeletionAcceptResponse,
    AccountDeletionConfirmInput,
    AccountDeletionConfirmResponse,
    AccountDeletionPreviewResponse,
    AccountDeletionStatusInput,
    AccountDeletionStatusResponse,
)
from policydesk_api.services import account_deletion

router = APIRouter(prefix="/auth", tags=["authentication"])


@router.get("/me/account-deletion")
def get_account_deletion_preview(user: CurrentUser) -> AccountDeletionPreviewResponse:
    return AccountDeletionPreviewResponse(**account_deletion.preview(user))


@router.post("/me/account-deletion/confirmation", status_code=201)
def confirm_account_deletion(
    payload: AccountDeletionConfirmInput, user: CurrentUser
) -> AccountDeletionConfirmResponse:
    return AccountDeletionConfirmResponse(
        **account_deletion.confirm(
            user,
            current_password=payload.currentPassword,
            revision=payload.revision,
            totp_code=payload.totpCode,
        )
    )


@router.post("/me/account-deletion", status_code=202)
def accept_account_deletion(
    payload: AccountDeletionAcceptInput,
    user: CurrentUser,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key", min_length=1, max_length=128)],
) -> AccountDeletionAcceptResponse:
    cleaned_key = idempotency_key.strip()
    if not cleaned_key:
        raise HTTPException(status_code=422, detail="Idempotency-Key header is required.")
    return AccountDeletionAcceptResponse(
        **account_deletion.accept(
            user,
            confirmation_token=payload.confirmationToken,
            revision=payload.revision,
            idempotency_key=cleaned_key,
        )
    )


@router.post("/account-deletion-status")
def get_account_deletion_status(
    payload: AccountDeletionStatusInput,
) -> AccountDeletionStatusResponse:
    return AccountDeletionStatusResponse(**account_deletion.get_status(payload.statusToken))
