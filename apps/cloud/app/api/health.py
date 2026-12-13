"""Health / readiness endpoints.

`/health` stays the in-process snapshot existing monitors already parse.
`/health/live` answers before any dependency is touched. `/health/ready`
asks the repository to confirm persistence, and returns 503 when it cannot.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request

from app import __version__
from app.capacity import capacity_snapshot
from app.db.repository import Repository
from app.dependencies import get_repository
from app.models.schemas import utcnow

router = APIRouter(tags=["health"])


@router.get("/health/live")
def live() -> dict:
    return {"status": "ok", "service": "promptworkspace-cloud", "version": __version__}


@router.get("/health/ready")
def ready(repo: Repository = Depends(get_repository)) -> dict:
    try:
        ok = repo.ping()
    except Exception as exc:  # noqa: BLE001 — readiness must not leak driver errors
        raise HTTPException(status_code=503, detail="persistence_unavailable") from exc
    if not ok:
        raise HTTPException(status_code=503, detail="persistence_unavailable")
    return {"status": "ok", "backend": repo.backend_name}


@router.get("/health")
def health(request: Request, repo: Repository = Depends(get_repository)) -> dict:
    state = request.app.state
    return {
        "status": "ok",
        "service": "promptworkspace-cloud",
        "version": __version__,
        "backend": repo.backend_name,
        "schema_version": getattr(state, "schema_version", "unknown"),
        "env": state.settings.app_env,
        # Cumulative sync counters (M7). Incremented by app/api/sync.py; they
        # only ever go up, and they are about work done, not about capacity.
        "metrics": getattr(state, "metrics", {}),
        # Point-in-time gauges for the four components that cap this service at
        # one container, plus the id an external uptime monitor compares across
        # polls to notice a second one (plan 0021 M4, app/capacity.py).
        # Additive: existing consumers read "metrics" and are untouched.
        "capacity": capacity_snapshot(state),
        "time": utcnow().isoformat(),
    }
