# ruff: noqa: E501
"""Initial schema: reproduces docs/schema.sql v0.2.0 verbatim.

Revision ID: 0001_initial
Revises:
Create Date: 2026-12-10
"""

from __future__ import annotations

from alembic import op

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None

# Statements copied verbatim from docs/schema.sql (PRAGMA lines excluded: foreign_keys is
# applied per connection by the engine). tests/test_api_migrations.py checks the resulting
# sqlite_master against the reference DDL.
UPGRADE_STATEMENTS: tuple[str, ...] = (
    """\
CREATE TABLE project (
  id TEXT PRIMARY KEY NOT NULL,
  root_relative_path TEXT NOT NULL,
  root_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  trusted INTEGER NOT NULL DEFAULT 0 CHECK (trusted IN (0,1)),
  created_at TEXT NOT NULL,
  last_opened_at TEXT NOT NULL
)""",
    """\
CREATE TABLE project_settings (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  root_tex TEXT,
  engine TEXT NOT NULL DEFAULT 'pdflatex' CHECK (engine IN ('pdflatex','xelatex','lualatex')),
  auto_build INTEGER NOT NULL DEFAULT 0 CHECK (auto_build IN (0,1)),
  auto_save INTEGER NOT NULL DEFAULT 0 CHECK (auto_save IN (0,1)),
  debounce_ms INTEGER NOT NULL DEFAULT 800 CHECK (debounce_ms BETWEEN 300 AND 3000),
  timeout_seconds INTEGER NOT NULL DEFAULT 120 CHECK (timeout_seconds BETWEEN 30 AND 600)
)""",
    """\
CREATE TABLE app_setting (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL
)""",
    """\
CREATE TABLE session (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  active_path TEXT,
  layout_json TEXT NOT NULL CHECK (json_valid(layout_json)),
  viewer_json TEXT NOT NULL CHECK (json_valid(viewer_json)),
  updated_at TEXT NOT NULL
)""",
    """\
CREATE TABLE session_tab (
  project_id TEXT NOT NULL REFERENCES session(project_id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  tab_order INTEGER NOT NULL CHECK (tab_order >= 0),
  cursor_line INTEGER NOT NULL CHECK (cursor_line >= 0),
  cursor_character INTEGER NOT NULL CHECK (cursor_character >= 0),
  scroll_top REAL NOT NULL DEFAULT 0 CHECK (scroll_top >= 0),
  PRIMARY KEY (project_id, relative_path),
  UNIQUE (project_id, tab_order)
)""",
    """\
CREATE TABLE draft (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  base_hash TEXT,
  content TEXT NOT NULL,
  eol TEXT NOT NULL CHECK (eol IN ('LF','CRLF','MIXED')),
  bom INTEGER NOT NULL CHECK (bom IN (0,1)),
  editor_generation TEXT NOT NULL,
  buffer_version INTEGER NOT NULL CHECK (buffer_version >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, relative_path)
)""",
    """\
CREATE TABLE build (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  root_tex TEXT NOT NULL,
  engine TEXT NOT NULL CHECK (engine IN ('pdflatex','xelatex','lualatex')),
  trigger TEXT NOT NULL CHECK (trigger IN ('manual','auto','cli','mcp')),
  status TEXT NOT NULL CHECK (status IN ('queued','preparing','running','canceling','validating','succeeded','failed','canceled','interrupted')),
  created_at TEXT NOT NULL,
  started_at TEXT,
  idempotency_key TEXT,
  principal_id TEXT,
  finished_at TEXT,
  exit_code INTEGER,
  error_code TEXT,
  manifest_key TEXT,
  log_key TEXT,
  log_truncated INTEGER NOT NULL DEFAULT 0 CHECK (log_truncated IN (0,1)),
  UNIQUE (project_id, id),
  UNIQUE (project_id, principal_id, idempotency_key)
)""",
    """\
CREATE INDEX idx_build_recent ON build(project_id, created_at DESC)""",
    """\
CREATE TABLE artifact (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  build_id TEXT NOT NULL UNIQUE,
  pdf_key TEXT NOT NULL,
  synctex_key TEXT,
  pdf_sha256 TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  server_validated INTEGER NOT NULL DEFAULT 0 CHECK (server_validated IN (0,1)),
  created_at TEXT NOT NULL,
  UNIQUE (project_id, id),
  FOREIGN KEY (project_id,build_id) REFERENCES build(project_id,id) ON DELETE CASCADE
)""",
    """\
CREATE TABLE last_good_artifact (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  artifact_id TEXT NOT NULL,
  FOREIGN KEY (project_id,artifact_id) REFERENCES artifact(project_id,id) ON DELETE CASCADE
)""",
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
    """\
CREATE TABLE editor_lease (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  principal_id TEXT NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  dirty_paths_json TEXT NOT NULL CHECK (json_valid(dirty_paths_json))
)""",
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
    """\
CREATE INDEX idx_audit_project ON audit_event(project_id, created_at DESC)""",
    """\
CREATE INDEX idx_proposal_pending ON patch_proposal(project_id, status, expires_at)""",
)

DOWNGRADE_STATEMENTS: tuple[str, ...] = (
    "DROP INDEX IF EXISTS idx_proposal_pending",
    "DROP INDEX IF EXISTS idx_audit_project",
    "DROP TABLE IF EXISTS audit_event",
    "DROP TABLE IF EXISTS patch_proposal",
    "DROP TABLE IF EXISTS editor_lease",
    "DROP TABLE IF EXISTS browser_login_code",
    "DROP TABLE IF EXISTS principal",
    "DROP TABLE IF EXISTS last_good_artifact",
    "DROP TABLE IF EXISTS artifact",
    "DROP INDEX IF EXISTS idx_build_recent",
    "DROP TABLE IF EXISTS build",
    "DROP TABLE IF EXISTS draft",
    "DROP TABLE IF EXISTS session_tab",
    "DROP TABLE IF EXISTS session",
    "DROP TABLE IF EXISTS app_setting",
    "DROP TABLE IF EXISTS project_settings",
    "DROP TABLE IF EXISTS project",
)


def upgrade() -> None:
    for statement in UPGRADE_STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    for statement in DOWNGRADE_STATEMENTS:
        op.execute(statement)
