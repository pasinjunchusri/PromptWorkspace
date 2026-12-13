// Typed queries for the local task graph. SQL stays in this module so route
// handlers and the sync loop stay transport and application code.

import { db } from "../db.ts";

export type ProjectRow = { id: string; name: string; path: string };

export type ModelConnectionRow = {
  id: string;
  role: "plan" | "code" | "thai" | "other";
  mode: "api_key" | "subscription";
  provider: string;
  endpoint: string;
  model: string;
  credential_ref: string | null;
  verified_at: string | null;
};

export type DiscussionRow = {
  id: string;
  project_id: string;
  parent_node_type: string;
  parent_node_id: string;
  author: string;
  body: string;
  source: string;
  updated_at: string;
};

const MODEL_COLUMNS =
  "id, role, mode, provider, endpoint, model, credential_ref, verified_at";

export function getProject(id: string): ProjectRow | undefined {
  return db.prepare("SELECT id, name, path FROM projects WHERE id = ?").get(id) as
    | ProjectRow
    | undefined;
}

export function getProjectPath(id: string): string | null {
  const row = db.prepare("SELECT path FROM projects WHERE id = ?").get(id) as
    | { path: string }
    | undefined;
  return row?.path ?? null;
}

export function projectExists(id: string): boolean {
  return Boolean(db.prepare("SELECT id FROM projects WHERE id = ?").get(id));
}

export function projectName(id: string): string | undefined {
  const row = db.prepare("SELECT name FROM projects WHERE id = ?").get(id) as
    | { name: string }
    | undefined;
  return row?.name;
}

export function projectPathTaken(path: string): boolean {
  return Boolean(db.prepare("SELECT id FROM projects WHERE path = ?").get(path));
}

export function listProjectsOrdered(): {
  id: string;
  name: string;
  path: string;
  created_at: string;
}[] {
  return db
    .prepare("SELECT id, name, path, created_at FROM projects ORDER BY created_at")
    .all() as { id: string; name: string; path: string; created_at: string }[];
}

export function listCloudIntegrationRows(): { project_id: string; config: string | null }[] {
  return db.prepare("SELECT project_id, config FROM integrations WHERE kind = 'cloud'").all() as {
    project_id: string;
    config: string | null;
  }[];
}

export function insertProject(id: string, name: string, path: string): void {
  db.prepare("INSERT INTO projects (id, name, path) VALUES (?, ?, ?)").run(id, name, path);
}

export function insertStageStates(projectId: string): void {
  const insertStage = db.prepare(
    "INSERT INTO stage_states (project_id, stage, status) VALUES (?, ?, 'not_started')",
  );
  for (const stage of ["scope", "spec", "skill"]) insertStage.run(projectId, stage);
}

export function insertGitIntegration(
  id: string,
  projectId: string,
  config: string | null,
): void {
  db.prepare(
    "INSERT INTO integrations (id, project_id, kind, required, config) VALUES (?, ?, 'git', 1, ?)",
  ).run(id, projectId, config);
}

export function stageGatePassed(projectId: string, stage: string): boolean {
  const row = db
    .prepare("SELECT gate_passed FROM stage_states WHERE project_id = ? AND stage = ?")
    .get(projectId, stage) as { gate_passed: number } | undefined;
  return row?.gate_passed === 1;
}

export function setStageStatus(projectId: string, stage: string, status: string): void {
  db.prepare("UPDATE stage_states SET status = ? WHERE project_id = ? AND stage = ?").run(
    status,
    projectId,
    stage,
  );
}

export function approveStage(projectId: string, stage: string, approver: string): void {
  db.prepare(
    "UPDATE stage_states SET gate_passed = 1, status = 'approved', approver = ? WHERE project_id = ? AND stage = ?",
  ).run(approver, projectId, stage);
}

export function approveAwaitingRequirements(projectId: string): void {
  db.prepare(
    "UPDATE requirements SET status = 'approved' WHERE project_id = ? AND status = 'awaiting_approval'",
  ).run(projectId);
}

export function approveUnapprovedSpecs(projectId: string, approver: string): void {
  db.prepare(
    `UPDATE spec_documents SET approved_by = ? WHERE requirement_id IN
     (SELECT id FROM requirements WHERE project_id = ?) AND approved_by IS NULL`,
  ).run(approver, projectId);
}

export function clearSpecChildren(specId: string): void {
  const tasks = db.prepare("SELECT id FROM tasks WHERE spec_id = ?").all(specId) as { id: string }[];
  for (const task of tasks) {
    db.prepare("DELETE FROM acceptance_criteria WHERE task_id = ?").run(task.id);
    db.prepare("DELETE FROM artifacts WHERE task_id = ?").run(task.id);
    db.prepare("UPDATE agent_runs SET task_id = NULL WHERE task_id = ?").run(task.id);
  }
  db.prepare("DELETE FROM tasks WHERE spec_id = ?").run(specId);
}

export function clearUnapprovedSpecs(requirementId: string): void {
  const specs = db
    .prepare("SELECT id FROM spec_documents WHERE requirement_id = ? AND approved_by IS NULL")
    .all(requirementId) as { id: string }[];
  for (const spec of specs) clearSpecChildren(spec.id);
  db.prepare(
    "DELETE FROM spec_documents WHERE requirement_id = ? AND approved_by IS NULL",
  ).run(requirementId);
}

export function deleteRequirement(id: string): void {
  db.prepare("DELETE FROM requirements WHERE id = ?").run(id);
}

export function clearUnapprovedScope(projectId: string): void {
  const reqs = db
    .prepare("SELECT id FROM requirements WHERE project_id = ? AND status = 'awaiting_approval'")
    .all(projectId) as { id: string }[];
  for (const requirement of reqs) {
    clearUnapprovedSpecs(requirement.id);
    deleteRequirement(requirement.id);
  }
}

export function insertAgentRun(
  id: string,
  projectId: string,
  modelConnectionId: string,
  action: string,
  inputRef: string,
): void {
  db.prepare(
    "INSERT INTO agent_runs (id, project_id, model_connection_id, action, input_ref, status) VALUES (?, ?, ?, ?, ?, 'running')",
  ).run(id, projectId, modelConnectionId, action, inputRef);
}

export function insertImplementRun(
  id: string,
  projectId: string,
  taskId: string,
  modelConnectionId: string | null,
  inputRef: string,
): void {
  db.prepare(
    "INSERT INTO agent_runs (id, project_id, task_id, model_connection_id, action, input_ref, status) VALUES (?, ?, ?, ?, 'implement', ?, 'running')",
  ).run(id, projectId, taskId, modelConnectionId, inputRef);
}

export function succeedAgentRun(id: string, outputRef: string): void {
  db.prepare("UPDATE agent_runs SET status = 'succeeded', output_ref = ? WHERE id = ?").run(
    outputRef,
    id,
  );
}

export function succeedAgentRunWithEvidence(id: string, outputRef: string, evidence: string): void {
  db.prepare(
    "UPDATE agent_runs SET status = 'succeeded', output_ref = ?, evidence = ? WHERE id = ?",
  ).run(outputRef, evidence, id);
}

export function failAgentRun(id: string, evidence: string): void {
  db.prepare("UPDATE agent_runs SET status = 'failed', evidence = ? WHERE id = ?").run(evidence, id);
}

export function insertRequirement(
  id: string,
  projectId: string,
  title: string,
  description: string,
): void {
  db.prepare(
    "INSERT INTO requirements (id, project_id, title, description, status) VALUES (?, ?, ?, ?, 'awaiting_approval')",
  ).run(id, projectId, title, description);
}

export function latestRequirement(projectId: string):
  | { id: string; title: string; description: string }
  | undefined {
  return db
    .prepare(
      "SELECT id, title, description FROM requirements WHERE project_id = ? ORDER BY created_at DESC LIMIT 1",
    )
    .get(projectId) as { id: string; title: string; description: string } | undefined;
}

export function insertSpecDocument(
  id: string,
  requirementId: string,
  content: string,
): void {
  db.prepare(
    "INSERT INTO spec_documents (id, requirement_id, content, version) VALUES (?, ?, ?, 1)",
  ).run(id, requirementId, content);
}

export function latestSpec(projectId: string):
  | { id: string; content: string; title: string }
  | undefined {
  return db
    .prepare(
      `SELECT sd.id, sd.content, r.title FROM spec_documents sd
       JOIN requirements r ON r.id = sd.requirement_id
       WHERE r.project_id = ? ORDER BY sd.created_at DESC LIMIT 1`,
    )
    .get(projectId) as { id: string; content: string; title: string } | undefined;
}

export function deleteTasksForSpec(specId: string): void {
  db.prepare("DELETE FROM tasks WHERE spec_id = ?").run(specId);
}

export function insertTask(id: string, specId: string, title: string, featureTag: string): void {
  db.prepare(
    "INSERT INTO tasks (id, spec_id, title, status, feature_tag) VALUES (?, ?, ?, 'todo', ?)",
  ).run(id, specId, title, featureTag);
}

export type ImplementationTask = {
  id: string;
  title: string;
  feature_tag: string | null;
  spec_content: string;
  requirement_title: string;
  project_id: string;
  project_path: string;
};

export function taskForImplementation(taskId: string): ImplementationTask | undefined {
  return db
    .prepare(
      `SELECT t.id, t.title, t.feature_tag, sd.content AS spec_content,
              r.title AS requirement_title, p.id AS project_id, p.path AS project_path
       FROM tasks t
       JOIN spec_documents sd ON sd.id = t.spec_id
       JOIN requirements r ON r.id = sd.requirement_id
       JOIN projects p ON p.id = r.project_id
       WHERE t.id = ?`,
    )
    .get(taskId) as ImplementationTask | undefined;
}

export function setTaskStatus(id: string, status: string): void {
  db.prepare("UPDATE tasks SET status = ? WHERE id = ?").run(status, id);
}

export function insertCodeArtifact(
  id: string,
  taskId: string,
  uri: string,
  commitSha: string | null,
): void {
  db.prepare(
    "INSERT INTO artifacts (id, task_id, kind, uri, commit_sha) VALUES (?, ?, 'code', ?, ?)",
  ).run(id, taskId, uri, commitSha);
}

export function listTaggedTasks(projectId: string): { id: string; feature_tag: string }[] {
  return db
    .prepare(
      `SELECT t.id, t.feature_tag FROM tasks t
       JOIN spec_documents sd ON sd.id = t.spec_id
       JOIN requirements r ON r.id = sd.requirement_id
       WHERE r.project_id = ? AND t.feature_tag IS NOT NULL`,
    )
    .all(projectId) as { id: string; feature_tag: string }[];
}

export function artifactExists(taskId: string, commitSha: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM artifacts WHERE task_id = ? AND commit_sha = ? LIMIT 1").get(
      taskId,
      commitSha,
    ),
  );
}

export function loadProjectGraph(projectId: string): {
  stages: unknown[];
  requirements: unknown[];
  agentRuns: unknown[];
} {
  const stages = db
    .prepare("SELECT stage, status, gate_passed, approver FROM stage_states WHERE project_id = ?")
    .all(projectId);
  const requirements = (
    db
      .prepare(
        "SELECT id, title, description, status, created_at FROM requirements WHERE project_id = ?",
      )
      .all(projectId) as { id: string }[]
  ).map((req) => ({
    ...req,
    specDocuments: (
      db
        .prepare(
          "SELECT id, version, approved_by, created_at, content FROM spec_documents WHERE requirement_id = ?",
        )
        .all(req.id) as { id: string }[]
    ).map((spec) => ({
      ...spec,
      tasks: (
        db
          .prepare(
            "SELECT id, title, status, feature_tag, assigned_user_id FROM tasks WHERE spec_id = ?",
          )
          .all(spec.id) as { id: string }[]
      ).map((task) => ({
        ...task,
        acceptanceCriteria: db
          .prepare("SELECT id, text FROM acceptance_criteria WHERE task_id = ?")
          .all(task.id),
        artifacts: db
          .prepare("SELECT id, kind, uri, commit_sha FROM artifacts WHERE task_id = ?")
          .all(task.id),
      })),
    })),
  }));
  const agentRuns = db
    .prepare(
      "SELECT id, action, status, input_ref, output_ref, evidence, created_at FROM agent_runs WHERE project_id = ? ORDER BY created_at",
    )
    .all(projectId);
  return { stages, requirements, agentRuns };
}

export function listModelConnections(): ModelConnectionRow[] {
  return db
    .prepare(`SELECT ${MODEL_COLUMNS} FROM model_connections ORDER BY created_at`)
    .all() as ModelConnectionRow[];
}

export function countVerifiedModelConnections(): number {
  const verified = db
    .prepare("SELECT COUNT(*) AS n FROM model_connections WHERE verified_at IS NOT NULL")
    .get() as { n: number };
  return verified.n;
}

export function getModelConnection(id: string): ModelConnectionRow | undefined {
  return db
    .prepare(`SELECT ${MODEL_COLUMNS} FROM model_connections WHERE id = ?`)
    .get(id) as ModelConnectionRow | undefined;
}

export function markModelVerified(id: string): void {
  db.prepare("UPDATE model_connections SET verified_at = datetime('now') WHERE id = ?").run(id);
}

export function clearModelVerified(id: string): void {
  db.prepare("UPDATE model_connections SET verified_at = NULL WHERE id = ?").run(id);
}

export function credentialRefsOfVerifiedRole(role: string): { credential_ref: string | null }[] {
  return db
    .prepare(
      "SELECT credential_ref FROM model_connections WHERE role = ? AND verified_at IS NOT NULL",
    )
    .all(role) as { credential_ref: string | null }[];
}

export function clearVerifiedRole(role: string): void {
  db.prepare(
    "UPDATE model_connections SET verified_at = NULL, credential_ref = NULL WHERE role = ? AND verified_at IS NOT NULL",
  ).run(role);
}

export function insertVerifiedModelConnection(
  id: string,
  role: string,
  mode: string,
  provider: string,
  endpoint: string,
  model: string,
  credentialRef: string | null,
): void {
  db.prepare(
    `INSERT INTO model_connections (id, role, mode, provider, endpoint, model, credential_ref, verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
  ).run(id, role, mode, provider, endpoint, model, credentialRef);
}

export function modelCredentialRef(id: string): { credential_ref: string | null } | undefined {
  return db.prepare("SELECT credential_ref FROM model_connections WHERE id = ?").get(id) as
    | { credential_ref: string | null }
    | undefined;
}

export function clearModelCredential(id: string): void {
  db.prepare(
    "UPDATE model_connections SET verified_at = NULL, credential_ref = NULL WHERE id = ?",
  ).run(id);
}

export function readCloudLinkConfig(projectId: string): string | null {
  const row = db
    .prepare("SELECT config FROM integrations WHERE project_id = ? AND kind = 'cloud'")
    .get(projectId) as { config: string | null } | undefined;
  return row?.config ?? null;
}

export function upsertCloudLink(localProjectId: string, insertId: string, configJson: string): void {
  const existing = db
    .prepare("SELECT id FROM integrations WHERE project_id = ? AND kind = 'cloud'")
    .get(localProjectId) as { id: string } | undefined;
  if (existing) {
    db.prepare("UPDATE integrations SET config = ? WHERE id = ?").run(configJson, existing.id);
    return;
  }
  db.prepare(
    "INSERT INTO integrations (id, project_id, kind, config, required) VALUES (?, ?, 'cloud', ?, 0)",
  ).run(insertId, localProjectId, configJson);
}

export function deleteCloudLink(projectId: string): void {
  db.prepare("DELETE FROM integrations WHERE project_id = ? AND kind = 'cloud'").run(projectId);
}

export function listCloudProjectIds(): string[] {
  return (
    db.prepare("SELECT project_id FROM integrations WHERE kind = 'cloud'").all() as {
      project_id: string;
    }[]
  ).map((row) => row.project_id);
}

export function listDiscussions(
  projectId: string,
  parent?: { parentNodeType: string; parentNodeId: string },
): DiscussionRow[] {
  if (parent) {
    return db
      .prepare(
        `SELECT id, project_id, parent_node_type, parent_node_id, author, body, source, updated_at
         FROM discussions
         WHERE project_id = ? AND deleted_at IS NULL
           AND parent_node_type = ? AND parent_node_id = ?
         ORDER BY updated_at ASC`,
      )
      .all(projectId, parent.parentNodeType, parent.parentNodeId) as DiscussionRow[];
  }
  return db
    .prepare(
      `SELECT id, project_id, parent_node_type, parent_node_id, author, body, source, updated_at
       FROM discussions WHERE project_id = ? AND deleted_at IS NULL
       ORDER BY updated_at ASC`,
    )
    .all(projectId) as DiscussionRow[];
}

export function insertDiscussion(
  id: string,
  projectId: string,
  parentNodeType: string,
  parentNodeId: string,
  author: string,
  body: string,
): void {
  db.prepare(
    `INSERT INTO discussions (id, project_id, parent_node_type, parent_node_id, author, body, source)
     VALUES (?, ?, ?, ?, ?, ?, 'pz')`,
  ).run(id, projectId, parentNodeType, parentNodeId, author, body);
}

export function getDiscussion(id: string): DiscussionRow | undefined {
  return db
    .prepare(
      "SELECT id, project_id, parent_node_type, parent_node_id, author, body, source, updated_at FROM discussions WHERE id = ?",
    )
    .get(id) as DiscussionRow | undefined;
}

export type CachedMemberRow = {
  workspace_id: string;
  user_id: string;
  email: string | null;
  role: string;
};

export function replaceWorkspaceMembers(workspaceId: string, members: CachedMemberRow[]): void {
  db.prepare("DELETE FROM workspace_members_cache WHERE workspace_id = ?").run(workspaceId);
  const upsert = db.prepare(`
    INSERT INTO workspace_members_cache (workspace_id, user_id, email, role)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id, user_id) DO UPDATE SET email = excluded.email, role = excluded.role
  `);
  for (const member of members) {
    upsert.run(workspaceId, member.user_id, member.email, member.role);
  }
}

export function listWorkspaceMembers(workspaceId: string): CachedMemberRow[] {
  return db
    .prepare(
      "SELECT workspace_id, user_id, email, role FROM workspace_members_cache WHERE workspace_id = ?",
    )
    .all(workspaceId) as CachedMemberRow[];
}

export function deleteAllWorkspaceMembers(): void {
  db.prepare("DELETE FROM workspace_members_cache").run();
}

export function listRequirementsForSnapshot(projectId: string): {
  id: string;
  title: string;
  description: string;
  status: string;
}[] {
  return db
    .prepare("SELECT id, title, description, status FROM requirements WHERE project_id = ?")
    .all(projectId) as { id: string; title: string; description: string; status: string }[];
}

export function listSpecDocumentsForSnapshot(projectId: string): {
  id: string;
  requirement_id: string;
  content: string;
  version: number;
  approved_by: string | null;
}[] {
  return db
    .prepare(
      `SELECT sd.id, sd.requirement_id, sd.content, sd.version, sd.approved_by
       FROM spec_documents sd
       JOIN requirements r ON sd.requirement_id = r.id
       WHERE r.project_id = ?`,
    )
    .all(projectId) as {
    id: string;
    requirement_id: string;
    content: string;
    version: number;
    approved_by: string | null;
  }[];
}

export function listTasksForSnapshot(projectId: string): {
  id: string;
  spec_id: string;
  title: string;
  status: string;
  feature_tag: string | null;
}[] {
  return db
    .prepare(
      `SELECT t.id, t.spec_id, t.title, t.status, t.feature_tag
       FROM tasks t
       JOIN spec_documents sd ON t.spec_id = sd.id
       JOIN requirements r ON sd.requirement_id = r.id
       WHERE r.project_id = ?`,
    )
    .all(projectId) as {
    id: string;
    spec_id: string;
    title: string;
    status: string;
    feature_tag: string | null;
  }[];
}

export function listCriteriaTexts(taskId: string): { text: string }[] {
  return db.prepare("SELECT text FROM acceptance_criteria WHERE task_id = ?").all(taskId) as {
    text: string;
  }[];
}

export function listArtifactsForSnapshot(projectId: string): {
  id: string;
  task_id: string;
  kind: string;
  uri: string;
  commit_sha: string | null;
}[] {
  return db
    .prepare(
      `SELECT a.id, a.task_id, a.kind, a.uri, a.commit_sha
       FROM artifacts a
       JOIN tasks t ON a.task_id = t.id
       JOIN spec_documents sd ON t.spec_id = sd.id
       JOIN requirements r ON sd.requirement_id = r.id
       WHERE r.project_id = ?`,
    )
    .all(projectId) as {
    id: string;
    task_id: string;
    kind: string;
    uri: string;
    commit_sha: string | null;
  }[];
}

export function listAgentRunsForSnapshot(projectId: string): {
  id: string;
  task_id: string | null;
  action: string;
  status: string;
  evidence: string | null;
  model_role: string | null;
}[] {
  return db
    .prepare(
      `SELECT ar.id, ar.task_id, ar.action, ar.status, ar.evidence, mc.role AS model_role
       FROM agent_runs ar
       LEFT JOIN model_connections mc ON ar.model_connection_id = mc.id
       WHERE ar.project_id = ?`,
    )
    .all(projectId) as {
    id: string;
    task_id: string | null;
    action: string;
    status: string;
    evidence: string | null;
    model_role: string | null;
  }[];
}

export function listPzDiscussions(projectId: string): {
  id: string;
  parent_node_type: string;
  parent_node_id: string;
  author: string;
  body: string;
  source: string;
  deleted_at: string | null;
}[] {
  return db
    .prepare(
      `SELECT id, parent_node_type, parent_node_id, author, body, source, deleted_at
       FROM discussions WHERE project_id = ? AND source = 'pz'`,
    )
    .all(projectId) as {
    id: string;
    parent_node_type: string;
    parent_node_id: string;
    author: string;
    body: string;
    source: string;
    deleted_at: string | null;
  }[];
}

export function upsertLocalDiscussion(
  id: string,
  projectId: string,
  parentNodeType: string,
  parentNodeId: string,
  author: string,
  body: string,
  source: string,
  deletedAt: string | null,
): void {
  db.prepare(
    `INSERT INTO discussions (id, project_id, parent_node_type, parent_node_id, author, body, source, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       parent_node_type = excluded.parent_node_type,
       parent_node_id = excluded.parent_node_id,
       author = excluded.author,
       body = excluded.body,
       source = excluded.source,
       deleted_at = excluded.deleted_at,
       updated_at = excluded.updated_at`,
  ).run(id, projectId, parentNodeType, parentNodeId, author, body, source, deletedAt);
}

export function updateTaskAssignee(assignedUserId: string | null, taskId: string): void {
  db.prepare("UPDATE tasks SET assigned_user_id = ? WHERE id = ?").run(assignedUserId, taskId);
}

export function upsertRequirement(
  id: string,
  projectId: string,
  title: string,
  description: string,
  status: string,
): void {
  db.prepare(
    `INSERT INTO requirements (id, project_id, title, description, status)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title, description = excluded.description, status = excluded.status`,
  ).run(id, projectId, title, description, status);
}

export function upsertSpecDocument(
  id: string,
  requirementId: string,
  content: string,
  version: number,
  approvedBy: string | null,
): void {
  db.prepare(
    `INSERT INTO spec_documents (id, requirement_id, content, version, approved_by)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       content = excluded.content, version = excluded.version, approved_by = excluded.approved_by`,
  ).run(id, requirementId, content, version, approvedBy);
}

export function upsertTask(
  id: string,
  specId: string,
  title: string,
  status: string,
  featureTag: string | null,
  assignedUserId: string | null,
): void {
  db.prepare(
    `INSERT INTO tasks (id, spec_id, title, status, feature_tag, assigned_user_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       spec_id = excluded.spec_id, title = excluded.title,
       status = excluded.status, feature_tag = excluded.feature_tag,
       assigned_user_id = excluded.assigned_user_id`,
  ).run(id, specId, title, status, featureTag, assignedUserId);
}

export function deleteCriteriaForTask(taskId: string): void {
  db.prepare("DELETE FROM acceptance_criteria WHERE task_id = ?").run(taskId);
}

export function insertCriterion(id: string, taskId: string, text: string): void {
  db.prepare("INSERT INTO acceptance_criteria (id, task_id, text) VALUES (?, ?, ?)").run(
    id,
    taskId,
    text,
  );
}

export function upsertArtifact(
  id: string,
  taskId: string,
  kind: string,
  uri: string,
  commitSha: string | null,
): void {
  db.prepare(
    `INSERT INTO artifacts (id, task_id, kind, uri, commit_sha)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       task_id = excluded.task_id, kind = excluded.kind,
       uri = excluded.uri, commit_sha = excluded.commit_sha`,
  ).run(id, taskId, kind, uri, commitSha);
}

export function upsertAgentRun(
  id: string,
  projectId: string,
  taskId: string | null,
  action: string,
  status: string,
  evidence: string | null,
): void {
  db.prepare(
    `INSERT INTO agent_runs (id, project_id, task_id, action, status, evidence)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       task_id = excluded.task_id, action = excluded.action,
       status = excluded.status, evidence = excluded.evidence`,
  ).run(id, projectId, taskId, action, status, evidence);
}
