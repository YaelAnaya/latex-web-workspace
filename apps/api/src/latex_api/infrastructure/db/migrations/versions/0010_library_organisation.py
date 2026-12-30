"""Collections, tags, favourites and reading state of the library (ADR-0016).

Only new tables, so that the downgrade drops them and leaves the library as it was. A reference
without a row in ``reference_mark`` is not a favourite and has not been read.

Revision ID: 0010_library_organisation
Revises: 0009_reference_files
Create Date: 2026-12-29
"""

from __future__ import annotations

from alembic import op

revision = "0010_library_organisation"
down_revision = "0009_reference_files"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

COLLECTION = """\
CREATE TABLE collection (
  id TEXT PRIMARY KEY NOT NULL,
  parent_id TEXT REFERENCES collection(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_folded TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)"""

REFERENCE_COLLECTION = """\
CREATE TABLE reference_collection (
  reference_id TEXT NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  collection_id TEXT NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
  PRIMARY KEY (reference_id, collection_id)
)"""

TAG = """\
CREATE TABLE tag (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  name_folded TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)"""

REFERENCE_TAG = """\
CREATE TABLE reference_tag (
  reference_id TEXT NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  PRIMARY KEY (reference_id, tag_id)
)"""

REFERENCE_MARK = """\
CREATE TABLE reference_mark (
  reference_id TEXT PRIMARY KEY NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  favorite INTEGER NOT NULL CHECK (favorite IN (0,1)),
  reading_state TEXT NOT NULL CHECK (reading_state IN ('unread','reading','read'))
)"""

PROPOSAL_COLLECTION = """\
CREATE TABLE proposal_collection (
  proposal_id TEXT PRIMARY KEY NOT NULL REFERENCES reference_proposal(id) ON DELETE CASCADE,
  collection_id TEXT NOT NULL REFERENCES collection(id) ON DELETE CASCADE
)"""

INDEXES = (
    "CREATE UNIQUE INDEX idx_collection_name ON collection(COALESCE(parent_id, ''), name_folded)",
    "CREATE INDEX idx_reference_collection_collection ON reference_collection(collection_id)",
    "CREATE INDEX idx_reference_tag_tag ON reference_tag(tag_id)",
)

TABLES = (COLLECTION, REFERENCE_COLLECTION, TAG, REFERENCE_TAG, REFERENCE_MARK, PROPOSAL_COLLECTION)


def upgrade() -> None:
    for statement in (*TABLES, *INDEXES):
        op.execute(statement)


def downgrade() -> None:
    for table in (
        "proposal_collection",
        "reference_mark",
        "reference_tag",
        "tag",
        "reference_collection",
        "collection",
    ):
        op.execute(f"DROP TABLE {table}")
