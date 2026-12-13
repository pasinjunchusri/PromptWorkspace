"""Map data-tier failures onto the HTTP details the routes already use.

Route handlers catch these exceptions themselves when they have extra logging
to do. This handler is the backstop: a path that lets one escape still answers
with the same status and `detail` instead of a 500.
"""

from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.db.repository import CrossProjectWrite, StageInputsUnavailable, TrackerAccountConflict


def install_domain_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(CrossProjectWrite)
    async def cross_project_write(_request: Request, _exc: CrossProjectWrite) -> JSONResponse:
        return JSONResponse(
            status_code=409, content={"detail": "entity_belongs_to_another_project"}
        )

    @app.exception_handler(TrackerAccountConflict)
    async def tracker_account_conflict(
        _request: Request, exc: TrackerAccountConflict
    ) -> JSONResponse:
        return JSONResponse(
            status_code=409,
            content={"detail": f"tracker_account_already_bound:{exc.account_key}"},
        )

    @app.exception_handler(StageInputsUnavailable)
    async def stage_inputs_unavailable(
        _request: Request, _exc: StageInputsUnavailable
    ) -> JSONResponse:
        return JSONResponse(status_code=503, content={"detail": "stage_inputs_unavailable"})
