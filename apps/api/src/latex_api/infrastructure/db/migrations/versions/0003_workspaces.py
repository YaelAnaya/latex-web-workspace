"""Workspaces (named groups of projects) and project lifecycle (archive, trash).

* ``workspace``: a named group; names are unique ignoring case.
* ``workspace_project``: many-to-many membership (a project can live in several workspaces).
  Deleting a workspace or a project removes only the membership rows.
* ``project_lifecycle``: optional archive/trash timestamps, kept out of ``project`` so its
  reference DDL (and the tables pointing at it) stay untouched. No row means active.

Revision ID: 0003_workspaces
Revises: 0002_local_access
Create Date: 2026-12-12
"""

from __future__ import annotations

from alembic import op

revision = "0003_workspaces"
down_revision = "0002_local_access"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

WORKSPACE = """\
CREATE TABLE workspace (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)"""

WORKSPACE_PROJECT = """\
CREATE TABLE workspace_project (
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, project_id)
)"""

PROJECT_LIFECYCLE = """\
CREATE TABLE project_lifecycle (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  archived_at TEXT,
  trashed_at TEXT
)"""

IDX_WORKSPACE_NAME = "CREATE UNIQUE INDEX idx_workspace_name ON workspace(name COLLATE NOCASE)"
IDX_WORKSPACE_PROJECT = (
    "CREATE INDEX idx_workspace_project_project ON workspace_project(project_id)"
)

UPGRADE_STATEMENTS = (
    WORKSPACE,
    IDX_WORKSPACE_NAME,
    WORKSPACE_PROJECT,
    IDX_WORKSPACE_PROJECT,
    PROJECT_LIFECYCLE,
)

DOWNGRADE_STATEMENTS = (
    "DROP TABLE project_lifecycle",
    "DROP INDEX idx_workspace_project_project",
    "DROP TABLE workspace_project",
    "DROP INDEX idx_workspace_name",
    "DROP TABLE workspace",
)


def upgrade() -> None:
    for statement in UPGRADE_STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    for statement in DOWNGRADE_STATEMENTS:
        op.execute(statement)
