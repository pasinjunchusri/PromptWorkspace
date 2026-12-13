// Thin fetch wrapper against apps/cloud, mirroring cloudFetch in
// apps/engine/src/cloudClient.ts on the browser side.

import { CLOUD_API_URL } from "./config";
import type {
  DeployConnection,
  DeploymentStatus,
  DeploymentTemplateOut,
  DocumentOut,
  GithubRepoList,
  IndexStatus,
  PolicyScope,
  PolicyTemplateOut,
  PrefillOut,
  Project,
  RepoAnalysisOut,
  SeedPreview,
  StageDocumentOut,
  StageDocumentSaved,
  StageInputsOut,
  StageKind,
  Task,
  TaskStatus,
  WorkspaceMember,
  WorkspaceReindexResult,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The header apps/cloud reads, echoes and logs (apps/cloud/app/requestlog.py). */
const REQUEST_ID_HEADER = "X-Request-Id";

/**
 * A fresh id per cloud call (plan 0021 M3), so a user reporting "it failed at
 * 14:32" hands over a value that greps the cloud's JSON log lines and matches
 * the `request_id` tag on the Sentry event for the same request.
 *
 * `crypto.randomUUID` needs a secure context. That covers https and localhost
 * — every way this app is meant to be reached — but a plain-http internal
 * host is not one, and there it is simply `undefined`: without the fallback
 * every cloud call in the app would throw rather than lose a log id.
 */
function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * The single egress point for every cloud call this app makes.
 *
 * Deliberately carries no error-reporting code of its own (plan 0021 M2).
 * Sentry's browser SDK already records a breadcrumb per fetch — method, URL
 * and status, and nothing else — with no tracing enabled, which is the
 * context a failed cloud call needs. What it must NOT record is
 * `authHeaders`: that is a live Supabase bearer JWT, or the X-User-Id stub
 * credential. Headers are never collected (`dataCollection.httpHeaders:
 * false`) and are redacted again in `beforeSend` if one ever reaches an
 * event — both in src/lib/sentry.ts, both covered by src/lib/sentry.test.ts.
 * Adding a manual breadcrumb or context here would only create a second,
 * unscrubbed path for the same header.
 */
/**
 * Every cloud call leaves through here, including streams and multipart
 * uploads. JSON callers use `apiFetch`, which sets `content-type` itself.
 * Callers that must not send that header (a file upload) pass their own body
 * and headers.
 */
export function apiFetchResponse(
  path: string,
  authHeaders: Record<string, string>,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${CLOUD_API_URL}${path}`, {
    ...init,
    headers: {
      [REQUEST_ID_HEADER]: newRequestId(),
      ...authHeaders,
      ...((init.headers as Record<string, string>) ?? {}),
    },
  });
}

export async function apiFetch<T>(
  path: string,
  authHeaders: Record<string, string>,
  init: RequestInit = {},
): Promise<T> {
  const res = await apiFetchResponse(path, authHeaders, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...((init.headers as Record<string, string>) ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, (data as { detail?: string }).detail ?? `cloud HTTP ${res.status}`);
  }
  return data as T;
}

export function listMembers(workspaceId: string, authHeaders: Record<string, string>) {
  return apiFetch<WorkspaceMember[]>(`/workspaces/${workspaceId}/members`, authHeaders);
}

export function assignTask(
  projectId: string,
  taskId: string,
  assignedUserId: string | null,
  authHeaders: Record<string, string>,
) {
  return apiFetch<Task>(`/projects/${projectId}/tasks/${taskId}/assignment`, authHeaders, {
    method: "PATCH",
    body: JSON.stringify({ assigned_user_id: assignedUserId }),
  });
}

/**
 * Moving a card between board columns. Deliberately the narrow status route
 * and not a graph push — see the docstring on `set_task_status` in
 * apps/cloud/app/api/sync.py for why a full-`Task` write would clobber
 * tracker-owned fields. The `artifact` half of that endpoint's body is for
 * commit-driven closes (the VS Code extension); the board sends status alone.
 */
export function setTaskStatus(
  projectId: string,
  taskId: string,
  status: TaskStatus,
  authHeaders: Record<string, string>,
) {
  return apiFetch<Task>(`/projects/${projectId}/tasks/${taskId}/status`, authHeaders, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

// Uploaded source documents (PRDs and the like) live server-side, so the
// Planner reads them back on mount instead of remembering only what this
// browser tab happened to upload — otherwise a refresh loses the extracted
// state and invites the user to re-upload the same file.
export function listDocuments(projectId: string, authHeaders: Record<string, string>) {
  return apiFetch<DocumentOut[]>(`/projects/${projectId}/documents`, authHeaders);
}

// Direct fetch, not apiFetch: the response is the raw file (PDF bytes or
// Markdown source), not JSON. Returns a Blob the caller turns into an object
// URL for the PDF viewer or reads as text for the Markdown renderer.
export async function fetchDocumentContent(
  projectId: string,
  documentId: string,
  authHeaders: Record<string, string>,
): Promise<Blob> {
  const res = await apiFetchResponse(
    `/projects/${projectId}/documents/${documentId}/content`,
    authHeaders,
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, (data as { detail?: string }).detail ?? `cloud HTTP ${res.status}`);
  }
  return res.blob();
}

// Draft a stage's intake form from the uploaded PRD. The field list travels
// with the request: stage-forms.ts owns the questions, the cloud only answers
// them, so adding a field needs no cloud deploy.
export function prefillStage(
  projectId: string,
  stage: StageKind,
  fields: { key: string; label: string; hint?: string }[],
  authHeaders: Record<string, string>,
) {
  return apiFetch<PrefillOut>(`/projects/${projectId}/prefill/${stage}`, authHeaders, {
    method: "POST",
    body: JSON.stringify({ fields }),
  });
}

export function getStageDocument(
  projectId: string,
  stage: StageKind,
  authHeaders: Record<string, string>,
) {
  return apiFetch<StageDocumentOut>(`/projects/${projectId}/stage-documents/${stage}`, authHeaders);
}

export function updateStageDocument(
  projectId: string,
  stage: StageKind,
  content: string,
  authHeaders: Record<string, string>,
) {
  return apiFetch<StageDocumentSaved>(
    `/projects/${projectId}/stage-documents/${stage}`,
    authHeaders,
    {
      method: "PATCH",
      body: JSON.stringify({ content }),
    },
  );
}

export function getStageInputs(
  projectId: string,
  stage: StageKind,
  authHeaders: Record<string, string>,
) {
  return apiFetch<StageInputsOut>(`/projects/${projectId}/stage-inputs/${stage}`, authHeaders);
}

/** Replaces the stage's stored answers wholesale. */
export function putStageInputs(
  projectId: string,
  stage: StageKind,
  inputs: Record<string, string>,
  authHeaders: Record<string, string>,
) {
  return apiFetch<StageInputsOut>(`/projects/${projectId}/stage-inputs/${stage}`, authHeaders, {
    method: "PUT",
    body: JSON.stringify({ inputs }),
  });
}

// Idempotent — the design doc calls this "automatic on first Tech Lead
// interaction", so the client may fire it repeatedly (server no-ops if
// already tech_review).
export function startTechReview(projectId: string, authHeaders: Record<string, string>) {
  return apiFetch<Project>(`/projects/${projectId}/lifecycle/start-tech-review`, authHeaders, {
    method: "POST",
  });
}

// Built-in (and, later, workspace) compliance templates offered by the Policy
// Scope picker. Includes each template's full body — six small files, so a
// preview needs no second round trip.
export function listPolicyTemplates(authHeaders: Record<string, string>) {
  return apiFetch<PolicyTemplateOut[]>("/policy-templates", authHeaders);
}

// Full-replace PATCH: `scope` is the project's entire policy scope going
// forward, not a delta.
export function updatePolicyScope(
  projectId: string,
  scope: PolicyScope,
  authHeaders: Record<string, string>,
) {
  return apiFetch<Project>(`/projects/${projectId}/policy-scope`, authHeaders, {
    method: "PATCH",
    body: JSON.stringify(scope),
  });
}

// Deployment templates offered to the Tech Lead (ADR 0021). Each row
// carries its scaffold paths and full workflow text, so the picker previews
// what a template will commit without a request per template — the same
// reasoning as listPolicyTemplates above.
export function listDeploymentTemplates(authHeaders: Record<string, string>) {
  return apiFetch<DeploymentTemplateOut[]>("/deployment-templates", authHeaders);
}

// Admin-only on the server, and frozen once the repo exists (409
// project_frozen) — the repo already carries the previous template's
// scaffold, so the selection must not drift from what was committed.
export function updateDeploymentConfig(
  projectId: string,
  templateId: string,
  providerValues: Record<string, string>,
  authHeaders: Record<string, string>,
) {
  return apiFetch<Project>(`/projects/${projectId}/deployment-config`, authHeaders, {
    method: "PATCH",
    body: JSON.stringify({ template_id: templateId, provider_values: providerValues }),
  });
}

// Membership-only read, deliberately: a business user finding the running
// application is the reason the feature exists, so this is not admin-gated.
export function getDeploymentStatus(projectId: string, authHeaders: Record<string, string>) {
  return apiFetch<DeploymentStatus>(`/projects/${projectId}/deployment`, authHeaders);
}

// Admin-only on the server. Verified against the provider before storage, so
// a 400 here means the provider rejected the token, not that we did.
export function getDeployConnection(
  workspaceId: string,
  providerId: string,
  authHeaders: Record<string, string>,
) {
  return apiFetch<DeployConnection>(
    `/workspaces/${workspaceId}/integrations/deploy/${providerId}`,
    authHeaders,
  );
}

export function connectDeployProvider(
  workspaceId: string,
  providerId: string,
  body: { token: string; values: Record<string, string> },
  authHeaders: Record<string, string>,
) {
  return apiFetch<DeployConnection>(
    `/workspaces/${workspaceId}/integrations/deploy/${providerId}`,
    authHeaders,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

export function disconnectDeployProvider(
  workspaceId: string,
  providerId: string,
  authHeaders: Record<string, string>,
) {
  return apiFetch<DeployConnection>(
    `/workspaces/${workspaceId}/integrations/deploy/${providerId}`,
    authHeaders,
    { method: "DELETE" },
  );
}

// Membership-only read on the server, deliberately — the import gate exists
// for business users, who are not admins. Returns the connected `owner` even
// when the list is empty: that is the out-of-scope-owner state, and the
// connection-status endpoint that would otherwise supply it is admin-only.
export function listGithubRepos(workspaceId: string, authHeaders: Record<string, string>) {
  return apiFetch<GithubRepoList>(
    `/workspaces/${workspaceId}/integrations/github/repos`,
    authHeaders,
  );
}

export function createProject(
  body: { name: string; workspace_id: string; import_repo_full_name?: string },
  authHeaders: Record<string, string>,
) {
  return apiFetch<Project>("/projects", authHeaders, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function createRepository(
  projectId: string,
  body: { name?: string; private?: boolean },
  authHeaders: Record<string, string>,
) {
  return apiFetch<Project>(`/projects/${projectId}/lifecycle/create-repository`, authHeaders, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// Plan 0027. Member-readable and answers `status: "none"` rather than 404
// when the repository was never analyzed. The analysis stream is
// openRepoAnalysis, used by useRepoAnalysis.ts.
export function getRepoAnalysis(projectId: string, authHeaders: Record<string, string>) {
  return apiFetch<RepoAnalysisOut>(`/projects/${projectId}/repo-analysis`, authHeaders);
}

// Admin-only. A non-empty baseline opens the Plan/Tasks gate on its own —
// a hand-written one counts as much as a generated one — and clearing it
// closes the gate again. 409 repo_analysis_not_found before any analysis.
export function patchRepoAnalysis(
  projectId: string,
  baseline: string,
  authHeaders: Record<string, string>,
) {
  return apiFetch<RepoAnalysisOut>(`/projects/${projectId}/repo-analysis`, authHeaders, {
    method: "PATCH",
    body: JSON.stringify({ baseline }),
  });
}

// Admin-only dry run of create-repository's seed commit against the
// repository's live tree, so the Tech Lead consents to paths rather than to
// a promise. Non-empty `conflicts` means the real call will refuse.
export function getSeedPreview(projectId: string, authHeaders: Record<string, string>) {
  return apiFetch<SeedPreview>(`/projects/${projectId}/repository/seed-preview`, authHeaders);
}

// Enqueue-only: returns as soon as the embed jobs are queued, with no
// completion signal of its own (apps/cloud/app/api/assistant.py). The UI
// must say "queued", never "indexed" — pair with getIndexStatus below to
// show whether the queue actually drained.
export function reindexProject(projectId: string, authHeaders: Record<string, string>) {
  return apiFetch<{ enqueued: number }>(`/projects/${projectId}/assistant/reindex`, authHeaders, {
    method: "POST",
  });
}

// The honest completion signal reindexProject doesn't provide: what's
// actually indexed right now, read fresh from storage rather than inferred
// from an enqueue response.
export function getIndexStatus(projectId: string, authHeaders: Record<string, string>) {
  return apiFetch<IndexStatus>(`/projects/${projectId}/assistant/index-status`, authHeaders);
}

export function openStageGeneration(
  projectId: string,
  stage: StageKind,
  userInput: string,
  authHeaders: Record<string, string>,
): Promise<Response> {
  return apiFetchResponse(`/projects/${projectId}/generate/${stage}`, authHeaders, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ user_input: userInput }),
  });
}

export function openRepoAnalysis(
  projectId: string,
  authHeaders: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  return apiFetchResponse(`/projects/${projectId}/repo-analysis`, authHeaders, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
  });
}

export function openAssistantChat(
  projectId: string,
  question: string,
  authHeaders: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  return apiFetchResponse(`/projects/${projectId}/assistant/chat`, authHeaders, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question }),
    signal,
  });
}

export function uploadProjectDocument(
  projectId: string,
  file: File,
  authHeaders: Record<string, string>,
): Promise<Response> {
  const body = new FormData();
  body.append("file", file);
  return apiFetchResponse(`/projects/${projectId}/documents`, authHeaders, {
    method: "POST",
    body,
  });
}

// Same enqueue-only contract as reindexProject, fanned out across every
// project in the workspace (apps/cloud/app/api/assistant.py::reindex_workspace).
// There is no workspace-level index-status endpoint — the response's
// per-project breakdown is the only completion signal this call gets.
export function reindexWorkspace(workspaceId: string, authHeaders: Record<string, string>) {
  return apiFetch<WorkspaceReindexResult>(
    `/workspaces/${workspaceId}/assistant/reindex`,
    authHeaders,
    { method: "POST" },
  );
}
