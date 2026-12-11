# ruff: noqa: E501
"""Local no-auth access model (ADR-0006): drop principals and login codes.

* ``browser_login_code`` and ``principal`` are dropped.
* ``build.principal_id`` is renamed ``client_id`` (idempotency scope; ``RENAME COLUMN`` keeps the
  table in place, which matters because ``artifact`` cascades from ``build``).
* ``editor_lease`` loses ``principal_id`` (the lease is keyed by its generation).
* ``patch_proposal``: ``proposer_id`` → ``client_id`` + ``client_kind``/``client_label``;
  ``approved_by`` → ``approved_by_kind``/``approved_by_label``.
* ``audit_event``: ``principal_id`` → ``client_kind``/``client_label``.

Kinds and labels are copied from the old principal rows (``browser`` becomes ``web``).

Why hand-written table rebuilds instead of Alembic batch mode: migrations run on a connection
with ``foreign_keys=ON`` inside a transaction (the PRAGMA cannot be changed there), and batch
mode's "create tmp, copy, drop, rename tmp" stores the DDL as ``CREATE TABLE "name"``. Renaming
the *old* table aside instead keeps the reference DDL of docs/schema.sql verbatim, and is safe
because none of the rebuilt tables (lease, proposal, audit) is referenced by another table, so
the rename rewrites no foreign key and dropping the old copy cascades nowhere. ``build`` *is*
referenced (artifact → build, ON DELETE CASCADE), which is why it is only column-renamed.

Downgrade is lossy by necessity: proposals and leases cannot reference principals that no longer
exist, so they are deleted; audit rows keep everything except the actor.

Revision ID: 0002_local_access
Revises: 0001_initial
Create Date: 2026-12-11
"""

from __future__ import annotations

from alembic import op

revision = "0002_local_access"
down_revision = "0001_initial"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

EDITOR_LEASE = """\
CREATE TABLE editor_lease (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  dirty_paths_json TEXT NOT NULL CHECK (json_valid(dirty_paths_json))
)"""

PATCH_PROPOSAL = """\
CREATE TABLE patch_proposal (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  client_kind TEXT CHECK (client_kind IN ('web','cli','mcp')),
  client_label TEXT,
  relative_path TEXT NOT NULL,
  base_hash TEXT NOT NULL,
  patch_text TEXT NOT NULL,
  patch_digest TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired','applying','applied','conflict','interrupted')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_by_kind TEXT CHECK (approved_by_kind IN ('web','cli','mcp')),
  approved_by_label TEXT,
  approved_at TEXT,
  applied_at TEXT,
  result_hash TEXT,
  UNIQUE(project_id, client_id, idempotency_key)
)"""

AUDIT_EVENT = """\
CREATE TABLE audit_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_kind TEXT CHECK (client_kind IN ('web','cli','mcp')),
  client_label TEXT,
  project_id TEXT REFERENCES project(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  request_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL
)"""

IDX_AUDIT = "CREATE INDEX idx_audit_project ON audit_event(project_id, created_at DESC)"
IDX_PROPOSAL = "CREATE INDEX idx_proposal_pending ON patch_proposal(project_id, status, expires_at)"

UPGRADE_STATEMENTS: tuple[str, ...] = (
    "ALTER TABLE build RENAME COLUMN principal_id TO client_id",
    # editor_lease
    "ALTER TABLE editor_lease RENAME TO _old_editor_lease",
    EDITOR_LEASE,
    """INSERT INTO editor_lease (project_id, generation, expires_at, dirty_paths_json)
SELECT project_id, generation, expires_at, dirty_paths_json FROM _old_editor_lease""",
    "DROP TABLE _old_editor_lease",
    # patch_proposal
    "DROP INDEX idx_proposal_pending",
    "ALTER TABLE patch_proposal RENAME TO _old_patch_proposal",
    PATCH_PROPOSAL,
    """INSERT INTO patch_proposal (
  id, project_id, client_id, client_kind, client_label, relative_path, base_hash, patch_text,
  patch_digest, idempotency_key, status, created_at, expires_at, approved_by_kind,
  approved_by_label, approved_at, applied_at, result_hash)
SELECT o.id, o.project_id, o.proposer_id, CASE p.kind WHEN 'browser' THEN 'web' ELSE p.kind END, p.label, o.relative_path,
  o.base_hash, o.patch_text, o.patch_digest, o.idempotency_key, o.status, o.created_at,
  o.expires_at, CASE a.kind WHEN 'browser' THEN 'web' ELSE a.kind END, a.label, o.approved_at, o.applied_at, o.result_hash
FROM _old_patch_proposal o
LEFT JOIN principal p ON p.id = o.proposer_id
LEFT JOIN principal a ON a.id = o.approved_by""",
    "DROP TABLE _old_patch_proposal",
    IDX_PROPOSAL,
    # audit_event (ids are kept: the activity feed pages by id)
    "DROP INDEX idx_audit_project",
    "ALTER TABLE audit_event RENAME TO _old_audit_event",
    AUDIT_EVENT,
    """INSERT INTO audit_event (
  id, client_kind, client_label, project_id, action, outcome, request_id, metadata_json,
  created_at)
SELECT o.id, CASE p.kind WHEN 'browser' THEN 'web' ELSE p.kind END, p.label, o.project_id, o.action, o.outcome, o.request_id,
  o.metadata_json, o.created_at
FROM _old_audit_event o
LEFT JOIN principal p ON p.id = o.principal_id""",
    "DROP TABLE _old_audit_event",
    IDX_AUDIT,
    # credentials are gone for good
    "DROP TABLE browser_login_code",
    "DROP TABLE principal",
)

# --- downgrade: the 0001 DDL (lossy, see the module docstring) --------------------------------

DOWNGRADE_STATEMENTS: tuple[str, ...] = (
    """\
CREATE TABLE principal (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('browser','cli','mcp')),
  label TEXT NOT NULL,
  project_id TEXT REFERENCES project(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  CHECK (kind != 'mcp' OR project_id IS NOT NULL)
)""",
    """\
CREATE TABLE browser_login_code (
  code_hash TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
)""",
    "ALTER TABLE build RENAME COLUMN client_id TO principal_id",
    "DROP TABLE editor_lease",
    """\
CREATE TABLE editor_lease (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  dirty_paths_json TEXT NOT NULL CHECK (json_valid(dirty_paths_json))
)""",
    "DROP INDEX idx_proposal_pending",
    "DROP TABLE patch_proposal",
    """\
CREATE TABLE patch_proposal (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  proposer_id TEXT NOT NULL REFERENCES principal(id),
  relative_path TEXT NOT NULL,
  base_hash TEXT NOT NULL,
  patch_text TEXT NOT NULL,
  patch_digest TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired','applying','applied','conflict','interrupted')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_by TEXT REFERENCES principal(id),
  approved_at TEXT,
  applied_at TEXT,
  result_hash TEXT,
  UNIQUE(project_id, proposer_id, idempotency_key)
)""",
    "DROP INDEX idx_audit_project",
    "ALTER TABLE audit_event RENAME TO _new_audit_event",
    """\
CREATE TABLE audit_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_id TEXT REFERENCES principal(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES project(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  request_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL
)""",
    """INSERT INTO audit_event (
  id, principal_id, project_id, action, outcome, request_id, metadata_json, created_at)
SELECT id, NULL, project_id, action, outcome, request_id, metadata_json, created_at
FROM _new_audit_event""",
    "DROP TABLE _new_audit_event",
    IDX_AUDIT,
    IDX_PROPOSAL,
)


def upgrade() -> None:
    for statement in UPGRADE_STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    for statement in DOWNGRADE_STATEMENTS:
        op.execute(statement)
