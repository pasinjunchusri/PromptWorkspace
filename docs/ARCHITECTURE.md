# Architecture

PromptWorkspace is a three-tier system spread across one pnpm workspace and one Python service. The tiers are a rule about who may talk to whom, not a new deployable. Every feature that existed before this split still does: the same routes, the same task graph, the same Supabase tables, and the same editor and desktop flows. What changed is that each tier now has an explicit boundary, and tests fail when a screen, a route, or a sync loop steps over it.

## The three tiers

**Presentation** is everything a person sees or an editor hosts. `apps/web` is the team UI. `apps/desktop` is the Tauri shell. `apps/vscode` is the extension's UI and command surface. These packages render state and send intent. They do not embed business rules that the server is responsible for enforcing, and they do not open a database. The web app's only Supabase client is the auth session in `apps/web/src/lib/auth.tsx`. Cloud HTTP goes through `apps/web/src/lib/api.ts`, including JSON calls, SSE streams, and multipart uploads. Presence is the one socket, in `apps/web/src/lib/presence.ts`. The desktop talks to the local engine only through `apps/desktop/src/api.ts`. The extension and the MCP server share `packages/cloud-client` and do not grow a second HTTP stack.

**Application** is where a request becomes a decision. `apps/cloud` is the authoritative service: FastAPI routers in `app/api/` authenticate the caller, check membership and role (`app/api/_guards.py`, `app/dependencies.py`), validate the body against the Pydantic models in `app/models/schemas.py`, and call domain modules (`generation/`, `deployments/`, `rag/`, `integrations/`, `documents/`, `policies/`). Those modules do not import a Supabase client. Domain failures that mean "this write is not allowed" (`CrossProjectWrite`, `TrackerAccountConflict`, `StageInputsUnavailable`) map to stable HTTP `detail` strings in `app/errors.py`, so a route that forgets to catch one still fails closed with the same code the route would have sent. `apps/engine` is the local application for the desktop path: Hono routes orchestrate git, the model gateway, and external coding agents, and they call `apps/engine/src/persistence` for every row they read or write. `apps/mcp` is a stdio transport over the same cloud client; its tools validate arguments and then call cloud or the local git helpers. They never push a full project graph.

**Data** is the only tier that knows how a row is stored. In the cloud, `app/db/repository.py` is the interface and `InMemoryRepository` is the hermetic implementation tests and local dev use. `app/db/supabase_repository.py` is the Postgres implementation, constructed once at process start. Route modules do not import it. Schema and row-level security live in `apps/cloud/migrations/` (the runner is `apps/cloud/scripts/migrate.py`). `supabase/config.toml` is the local Supabase project config; it is not a second schema. Document bytes go through `app/documents/storage.py`, and secrets through `app/secrets.py`, both behind the same kind of seam. On the engine, `src/db.ts` owns the SQLite file and its schema. `src/persistence/` is the typed query API. Application modules do not call `db.prepare`.

## Request paths

A Planner action in the web app starts in a React component, which calls a function in `src/lib/api.ts`. That function sends `Authorization` (or the stub `X-User-Id`) and `X-Request-Id` to `apps/cloud`. The router resolves the user, loads a `Repository` (user-scoped when Supabase auth is on, except for the tables grants reserve to the service role), and either reads or writes through that repository or through a domain service that itself takes the repository. The response is a typed DTO the web already models in `src/lib/types.ts`. Stage generation and repository analysis are the same path with an SSE body; the component parses frames, and the URL is still built inside `api.ts`.

A developer in VS Code or any MCP client uses `packages/cloud-client`. The extension and `apps/mcp` resolve the git remote to a cloud project, read tasks assigned to the signed-in user, and close a task with `PATCH /projects/{id}/tasks/{tid}/status`. That is the only write. The cloud remains the authority for the task graph (ADR 0020).

The desktop path is local. The Tauri webview calls the engine on `127.0.0.1`. Routes in `apps/engine/src/routes/` check the session bearer when one is configured, then call the persistence package or an application helper (the agent runner, the cloud sync loop, the backup writer). The sync loop is application logic: it decides what to pull and how to map status vocabularies. The SQL that applies those rows lives in the persistence package. Credentials stay in the OS keychain on macOS and Windows. On Linux, where this process has no libsecret binding, they are a mode `0600` file under `$XDG_CONFIG_HOME/promptworkspace/secrets`. That file is not world-readable; it is still readable by other programs running as the same user.

## Health

The cloud exposes three probes. `GET /health` is the in-process snapshot monitors already parse: version, backend name, schema version, counters, and capacity. It does not open a new database round trip. `GET /health/live` answers that the process is up. `GET /health/ready` calls `Repository.ping()` and returns 503 `persistence_unavailable` when the backend cannot answer. The memory backend always can. The Supabase backend runs a one-row read with the service-role client.

The engine's `GET /engine/health` now includes a `persistence` field from a `SELECT 1` against the local database, and returns 503 when that read fails. `GET /engine/health/live` stays a process-only probe. Both stay on the auth allowlist so the shell can check liveness before the session token arrives. The existing `ok` field is unchanged when the database is healthy.

## What this does not change

No route was removed. No table was renamed or dropped. Acceptance criteria are still `{text: string}[]`. The engine still runs TypeScript on Node with no build step. The cloud is still the source of truth for the shared task graph, and the engine's SQLite file is still a cache plus the offline desktop graph. Desktop, VS Code, and MCP behavior described in `CLAUDE.md` and the ADRs is intact, including the prohibition on a full-graph push from the editor surfaces. Scanned-PDF OCR remains the explicit stub in `app/documents/ocr.py`: the managed chat tier does not replace that provider, and calling the stub still fails closed rather than inventing text.

## Run and test

From the repository root, with Node 24+ and pnpm 9.11.0:

```sh
pnpm install
pnpm --dir apps/engine test
pnpm --dir apps/engine typecheck
pnpm --dir apps/web test
pnpm --dir apps/web typecheck
pnpm --dir apps/vscode test
pnpm --dir apps/mcp test
pnpm --dir packages/cloud-client test
```

Cloud, from `apps/cloud` with Python 3.10+ and the virtualenv in `CLAUDE.md`:

```sh
pytest
ruff check .
```

`pytest` uses the in-memory repository. It does not need Postgres. Contract and RLS suites stay opt-in, as they did before.

To run the system locally: `pnpm web` for the team UI on port 3000, and `uvicorn app.main:app --reload --port 8080` in `apps/cloud` for the API. Point the web app at it with `NEXT_PUBLIC_CLOUD_API_URL=http://localhost:8080`. The engine is `pnpm engine` on `127.0.0.1:47131`. The desktop shell is `pnpm desktop`. The extension and MCP server build with `pnpm vscode` and `pnpm mcp`.

Tier checks live next to the other tests. `apps/cloud/tests/test_tier.py` refuses a Supabase client import under `app/api/` and checks the domain-error map. `apps/engine/test/tier-boundary.test.ts` refuses `db.prepare` outside `src/db.ts` and `src/persistence/`, and refuses the desktop from calling the engine except through `src/api.ts`. `apps/web/src/lib/tierBoundary.test.ts` refuses cloud URLs and the Supabase client in screens.
