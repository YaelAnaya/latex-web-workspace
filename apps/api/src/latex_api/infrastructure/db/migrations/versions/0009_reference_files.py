"""Temporary PDFs of library references (ADR-0014).

One row per reference that has a PDF. The bytes are not in the database: they are temporary copies
in ``reference_files_dir``, deleted when ``expires_at`` passes. The downgrade forgets the rows; the
files are removed by hand or by the next sweep after upgrading again.

Revision ID: 0009_reference_files
Revises: 0008_research_sessions
Create Date: 2026-12-27
"""

from __future__ import annotations

from alembic import op

revision = "0009_reference_files"
down_revision = "0008_research_sessions"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

REFERENCE_FILE = """\
CREATE TABLE reference_file (
  reference_id TEXT PRIMARY KEY NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  added_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
)"""


def upgrade() -> None:
    op.execute(REFERENCE_FILE)


def downgrade() -> None:
    op.execute("DROP TABLE reference_file")
