"""Boundaries between transport, domain errors, and the data tier."""

import re
from pathlib import Path

from fastapi.testclient import TestClient

from app.db.repository import CrossProjectWrite, StageInputsUnavailable, TrackerAccountConflict
from app.main import create_app

_API = Path(__file__).resolve().parents[1] / "app" / "api"
# A comment may name the adapter. An import or a client constructor may not.
_ADAPTER_IMPORT = re.compile(
    r"^\s*(?:from\s+\S*supabase_repository\s+import|from\s+supabase\s+import|import\s+supabase\b)",
    re.MULTILINE,
)


def test_route_handlers_do_not_open_supabase():
    offenders: list[str] = []
    for path in sorted(_API.glob("*.py")):
        text = path.read_text()
        if "create_client(" in text or _ADAPTER_IMPORT.search(text):
            offenders.append(path.name)
    assert offenders == []


def test_unhandled_domain_errors_keep_their_http_details():
    app = create_app()

    @app.get("/__tier/cross")
    def cross() -> None:
        raise CrossProjectWrite("tasks", "t1", "other-project")

    @app.get("/__tier/tracker")
    def tracker() -> None:
        raise TrackerAccountConflict("jira", "https://acme.atlassian.net")

    @app.get("/__tier/stage")
    def stage() -> None:
        raise StageInputsUnavailable()

    with TestClient(app, raise_server_exceptions=False) as client:
        cross_res = client.get("/__tier/cross")
        tracker_res = client.get("/__tier/tracker")
        stage_res = client.get("/__tier/stage")

    assert cross_res.status_code == 409
    assert cross_res.json()["detail"] == "entity_belongs_to_another_project"
    assert tracker_res.status_code == 409
    assert tracker_res.json()["detail"] == (
        "tracker_account_already_bound:https://acme.atlassian.net"
    )
    assert stage_res.status_code == 503
    assert stage_res.json()["detail"] == "stage_inputs_unavailable"
