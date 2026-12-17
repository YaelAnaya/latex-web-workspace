"""Reference library (ADR-0007 §3): references, per-project usage and the generated file.

* ``reference``: one BibTeX entry of the global library. ``fields`` is the ordered JSON list
  ``[[name, rawValue], …]`` as parsed; ``citekey_folded`` (NFC + casefold) is UNIQUE, so keys are
  unique ignoring case; ``doi`` is normalised (lowercase, no resolver prefix) and indexed for
  de-duplication; ``author``/``title``/``year`` are derived plain text for search.
* ``project_reference``: explicit usage of a reference by a project; both sides cascade.
* ``project_library_file``: ownership record of the generated ``pliego.bib`` (hash of Pliego's
  last successful write); a file whose hash differs is never overwritten silently.

Revision ID: 0005_library
Revises: 0004_single_workspace
Create Date: 2026-12-17
"""

from __future__ import annotations

from alembic import op

revision = "0005_library"
down_revision = "0004_single_workspace"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

REFERENCE = """\
CREATE TABLE reference (
  id TEXT PRIMARY KEY NOT NULL,
  citekey TEXT NOT NULL CHECK (length(citekey) BETWEEN 1 AND 200),
  citekey_folded TEXT NOT NULL UNIQUE,
  entry_type TEXT NOT NULL,
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  doi TEXT,
  title TEXT,
  author TEXT,
  year TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)"""

PROJECT_REFERENCE = """\
CREATE TABLE project_reference (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  reference_id TEXT NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (project_id, reference_id)
)"""

PROJECT_LIBRARY_FILE = """\
CREATE TABLE project_library_file (
  project_id TEXT PRIMARY KEY NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  path TEXT NOT NULL DEFAULT 'pliego.bib',
  generated_hash TEXT,
  generated_at TEXT
)"""

IDX_REFERENCE_DOI = "CREATE INDEX idx_reference_doi ON reference(doi)"
IDX_PROJECT_REFERENCE_REFERENCE = (
    "CREATE INDEX idx_project_reference_reference ON project_reference(reference_id)"
)

UPGRADE_STATEMENTS = (
    REFERENCE,
    IDX_REFERENCE_DOI,
    PROJECT_REFERENCE,
    IDX_PROJECT_REFERENCE_REFERENCE,
    PROJECT_LIBRARY_FILE,
)

DOWNGRADE_STATEMENTS = (
    "DROP TABLE project_library_file",
    "DROP INDEX idx_project_reference_reference",
    "DROP TABLE project_reference",
    "DROP INDEX idx_reference_doi",
    "DROP TABLE reference",
)


def upgrade() -> None:
    for statement in UPGRADE_STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    for statement in DOWNGRADE_STATEMENTS:
        op.execute(statement)
