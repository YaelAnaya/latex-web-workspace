"""A project belongs to at most one workspace.

* Existing multi-memberships are collapsed: per project the membership with the earliest
  ``added_at`` survives (ties broken by the lowest ``workspace_id``); the others are deleted.
* ``idx_workspace_project_project`` becomes UNIQUE, so the database itself enforces the rule.
* The link table stays (it keeps ``added_at``); the primary key is unchanged.

Downgrade only relaxes the index again; the collapsed memberships are not restored.

Revision ID: 0004_single_workspace
Revises: 0003_workspaces
Create Date: 2026-12-16
"""

from __future__ import annotations

from alembic import op

revision = "0004_single_workspace"
down_revision = "0003_workspaces"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

IDX_WORKSPACE_PROJECT_UNIQUE = (
    "CREATE UNIQUE INDEX idx_workspace_project_project ON workspace_project(project_id)"
)
IDX_WORKSPACE_PROJECT_PLAIN = (
    "CREATE INDEX idx_workspace_project_project ON workspace_project(project_id)"
)

# Keep, per project, the earliest membership (then the lowest workspace id).
COLLAPSE = """\
DELETE FROM workspace_project
WHERE EXISTS (
  SELECT 1 FROM workspace_project AS keep
  WHERE keep.project_id = workspace_project.project_id
    AND (
      keep.added_at < workspace_project.added_at
      OR (keep.added_at = workspace_project.added_at
          AND keep.workspace_id < workspace_project.workspace_id)
    )
)"""


def upgrade() -> None:
    op.execute(COLLAPSE)
    op.execute("DROP INDEX idx_workspace_project_project")
    op.execute(IDX_WORKSPACE_PROJECT_UNIQUE)


def downgrade() -> None:
    op.execute("DROP INDEX idx_workspace_project_project")
    op.execute(IDX_WORKSPACE_PROJECT_PLAIN)
