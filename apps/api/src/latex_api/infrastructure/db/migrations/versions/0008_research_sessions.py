"""Research sessions and the research inbox (ADR-0013).

Adds the sessions of a project with their queries, one row per import an agent proposes (which
makes a retry harmless), and what a proposal says about its origin and its decision. Nothing
existing is rewritten.

Unregistering a project deletes its sessions, queries and imports; the proposals and the library
references stay. The downgrade loses the sessions and those columns, not the proposals.

Revision ID: 0008_research_sessions
Revises: 0007_reference_proposals
Create Date: 2026-12-27
"""

from __future__ import annotations

from alembic import op

revision = "0008_research_sessions"
down_revision = "0007_reference_proposals"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

RESEARCH_SESSION = """\
CREATE TABLE research_session (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  objective TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','running','paused','completed','cancelled')),
  databases TEXT NOT NULL CHECK (json_valid(databases)),
  year_from INTEGER,
  year_to INTEGER,
  inclusion_criteria TEXT NOT NULL,
  exclusion_criteria TEXT NOT NULL,
  notes TEXT NOT NULL,
  client_label TEXT,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (project_id, idempotency_key)
)"""

RESEARCH_QUERY = """\
CREATE TABLE research_query (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES research_session(id) ON DELETE CASCADE,
  database TEXT NOT NULL,
  query TEXT NOT NULL,
  filters TEXT NOT NULL,
  platform_total INTEGER CHECK (platform_total >= 0),
  examined INTEGER NOT NULL CHECK (examined >= 0),
  note TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  executed_at TEXT NOT NULL,
  UNIQUE (session_id, idempotency_key)
)"""

REFERENCE_IMPORT = """\
CREATE TABLE reference_import (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES research_session(id) ON DELETE SET NULL,
  query_id TEXT REFERENCES research_query(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  results TEXT NOT NULL CHECK (json_valid(results)),
  duplicates INTEGER NOT NULL,
  client_label TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, idempotency_key)
)"""

NEW_COLUMNS = (
    "project_id TEXT REFERENCES project(id) ON DELETE SET NULL",
    "session_id TEXT REFERENCES research_session(id) ON DELETE SET NULL",
    "query_id TEXT REFERENCES research_query(id) ON DELETE SET NULL",
    "import_id TEXT REFERENCES reference_import(id) ON DELETE SET NULL",
    "classification TEXT",
    "analysis_level TEXT",
    "summary TEXT",
    "keywords TEXT",
    "full_text TEXT",
    "verification TEXT",
    "retrieved_at TEXT",
    "original_bibtex TEXT",
    "decision_reason TEXT",
)

INDEXES = (
    "CREATE INDEX idx_research_session_project ON research_session(project_id, updated_at DESC)",
    "CREATE INDEX idx_reference_proposal_session ON reference_proposal(session_id)",
    "CREATE INDEX idx_reference_proposal_import ON reference_proposal(import_id)",
)

# --- downgrade: the table as 0007 left it ----------------------------------------------------

OLD_REFERENCE_PROPOSAL = """\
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

OLD_COLUMNS = (
    "id, identity, bibtex, citekey, entry_type, fields, doi, title, author, year, sources, "
    "source_url, note, client_key, client_label, status, created_at, decided_at, reference_id"
)
OLD_INDEXES = (
    "CREATE UNIQUE INDEX idx_reference_proposal_pending ON reference_proposal(identity) "
    "WHERE status = 'pending'",
    "CREATE INDEX idx_reference_proposal_status ON reference_proposal(status, created_at DESC)",
)


def upgrade() -> None:
    for statement in (RESEARCH_SESSION, RESEARCH_QUERY, REFERENCE_IMPORT):
        op.execute(statement)
    for column in NEW_COLUMNS:
        op.execute(f"ALTER TABLE reference_proposal ADD COLUMN {column}")
    for statement in INDEXES:
        op.execute(statement)


def downgrade() -> None:
    op.execute(
        f"CREATE TABLE reference_proposal_kept AS SELECT {OLD_COLUMNS} FROM reference_proposal"  # noqa: S608 - constant
    )
    op.execute("DROP TABLE reference_proposal")
    op.execute(OLD_REFERENCE_PROPOSAL)
    op.execute(
        f"INSERT INTO reference_proposal ({OLD_COLUMNS}) "  # noqa: S608 - constant
        f"SELECT {OLD_COLUMNS} FROM reference_proposal_kept"
    )
    op.execute("DROP TABLE reference_proposal_kept")
    for statement in OLD_INDEXES:
        op.execute(statement)
    for table in ("reference_import", "research_query", "research_session"):
        op.execute(f"DROP TABLE {table}")
