"""Reference proposals (ADR-0011): references an agent suggests, waiting for a person.

``identity`` is the normalised DOI or the folded title; the partial unique index keeps one pending
proposal per article. ``reference_id`` names the library reference an accepted proposal created
and is cleared if that reference is deleted later.

Revision ID: 0007_reference_proposals
Revises: 0006_spaces
Create Date: 2026-12-24
"""

from __future__ import annotations

from alembic import op

revision = "0007_reference_proposals"
down_revision = "0006_spaces"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

REFERENCE_PROPOSAL = """\
CREATE TABLE reference_proposal (
  id TEXT PRIMARY KEY NOT NULL,
  identity TEXT NOT NULL,
  bibtex TEXT NOT NULL,
  citekey TEXT NOT NULL,
  entry_type TEXT NOT NULL,
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  doi TEXT,
  title TEXT,
  author TEXT,
  year TEXT,
  sources TEXT NOT NULL CHECK (json_valid(sources)),
  source_url TEXT,
  note TEXT,
  client_key TEXT NOT NULL,
  client_label TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','rejected')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  reference_id TEXT REFERENCES reference(id) ON DELETE SET NULL
)"""

IDX_PENDING = (
    "CREATE UNIQUE INDEX idx_reference_proposal_pending ON reference_proposal(identity) "
    "WHERE status = 'pending'"
)
IDX_STATUS = (
    "CREATE INDEX idx_reference_proposal_status ON reference_proposal(status, created_at DESC)"
)


def upgrade() -> None:
    for statement in (REFERENCE_PROPOSAL, IDX_PENDING, IDX_STATUS):
        op.execute(statement)


def downgrade() -> None:
    op.execute("DROP INDEX idx_reference_proposal_status")
    op.execute("DROP INDEX idx_reference_proposal_pending")
    op.execute("DROP TABLE reference_proposal")
