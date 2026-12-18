from fastapi import APIRouter

from policydesk_api.services import maintenance

router = APIRouter(tags=["maintenance"])


@router.get("/maintenance")
def get_public_maintenance() -> dict:
    """Public maintenance status used by the maintenance page and sign-in screen."""
    return maintenance.public_status()
