"""Workspaces are renamed to spaces (vocabulary: docs/GLOSSARY.md).

"Workspace" named four different things (the group of projects, the mounted projects root, the
editor screen and the product), so the group is now a **space**. Only names change:

* ``workspace`` → ``space`` and ``workspace_project`` → ``space_project`` (column
  ``workspace_id`` → ``space_id``), with their indexes. The tables are re-created with the
  reference DDL and their rows copied, so ``sqlite_master`` matches ``docs/schema.sql`` exactly
  (``ALTER TABLE … RENAME`` would leave quoted names in the stored DDL).
* ``audit_event.action``: ``workspace.*`` → ``space.*``, so old activity rows keep reading like
  new ones.

Lossless both ways: downgrade restores the old names and every row.

Revision ID: 0006_spaces
Revises: 0005_library
Create Date: 2026-12-22
"""

from __future__ import annotations

from alembic import op

revision = "0006_spaces"
down_revision = "0005_library"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

SPACE = """\
CREATE TABLE space (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)"""

SPACE_PROJECT = """\
CREATE TABLE space_project (
  space_id TEXT NOT NULL REFERENCES space(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (space_id, project_id)
)"""

IDX_SPACE_NAME = "CREATE UNIQUE INDEX idx_space_name ON space(name COLLATE NOCASE)"
IDX_SPACE_PROJECT = "CREATE UNIQUE INDEX idx_space_project_project ON space_project(project_id)"

# --- previous DDL (0003 + the unique index of 0004), for the downgrade ------------------------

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

IDX_WORKSPACE_NAME = "CREATE UNIQUE INDEX idx_workspace_name ON workspace(name COLLATE NOCASE)"
IDX_WORKSPACE_PROJECT = (
    "CREATE UNIQUE INDEX idx_workspace_project_project ON workspace_project(project_id)"
)

# ``workspace.`` and ``space.`` are 10 and 6 characters: keep what follows the prefix.
UPGRADE_STATEMENTS = (
    SPACE,
    "INSERT INTO space (id, name, created_at, updated_at) "
    "SELECT id, name, created_at, updated_at FROM workspace",
    SPACE_PROJECT,
    "INSERT INTO space_project (space_id, project_id, added_at) "
    "SELECT workspace_id, project_id, added_at FROM workspace_project",
    "DROP INDEX idx_workspace_project_project",
    "DROP TABLE workspace_project",
    "DROP INDEX idx_workspace_name",
    "DROP TABLE workspace",
    IDX_SPACE_NAME,
    IDX_SPACE_PROJECT,
    "UPDATE audit_event SET action = 'space.' || substr(action, 11) "
    "WHERE action LIKE 'workspace.%'",
)

DOWNGRADE_STATEMENTS = (
    WORKSPACE,
    "INSERT INTO workspace (id, name, created_at, updated_at) "
    "SELECT id, name, created_at, updated_at FROM space",
    WORKSPACE_PROJECT,
    "INSERT INTO workspace_project (workspace_id, project_id, added_at) "
    "SELECT space_id, project_id, added_at FROM space_project",
    "DROP INDEX idx_space_project_project",
    "DROP TABLE space_project",
    "DROP INDEX idx_space_name",
    "DROP TABLE space",
    IDX_WORKSPACE_NAME,
    IDX_WORKSPACE_PROJECT,
    "UPDATE audit_event SET action = 'workspace.' || substr(action, 7) WHERE action LIKE 'space.%'",
)


def upgrade() -> None:
    for statement in UPGRADE_STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    for statement in DOWNGRADE_STATEMENTS:
        op.execute(statement)
