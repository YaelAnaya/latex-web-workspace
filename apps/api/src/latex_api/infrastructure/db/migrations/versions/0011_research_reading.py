"""Annotations of PDFs (ADR-0017) and research findings (ADR-0018).

Only new tables: the downgrade drops them and leaves the library as it was.

Revision ID: 0011_research_reading
Revises: 0010_library_organisation
Create Date: 2026-12-29
"""

from __future__ import annotations

from alembic import op

revision = "0011_research_reading"
down_revision = "0010_library_organisation"
branch_labels = None
depends_on = None

# --- new DDL (verbatim in docs/schema.sql) ---------------------------------------------------

REFERENCE_ANNOTATION = """\
CREATE TABLE reference_annotation (
  id TEXT PRIMARY KEY NOT NULL,
  reference_id TEXT NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  page INTEGER NOT NULL CHECK (page >= 1),
  quote TEXT NOT NULL,
  prefix TEXT NOT NULL,
  suffix TEXT NOT NULL,
  comment TEXT NOT NULL,
  color TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)"""

RESEARCH_FINDING = """\
CREATE TABLE research_finding (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  reference_id TEXT REFERENCES reference(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('review','source','interpretation','hypothesis','gap')),
  dimension TEXT NOT NULL,
  statement TEXT NOT NULL,
  quote TEXT NOT NULL,
  locator TEXT NOT NULL,
  coverage TEXT CHECK (coverage IN ('abstract','partial','full_text')),
  sections TEXT NOT NULL,
  counter_search TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','rejected')),
  client_label TEXT,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  CHECK ((kind = 'gap') = (reference_id IS NULL)),
  CHECK ((kind = 'review') = (coverage IS NOT NULL)),
  UNIQUE (project_id, content_hash)
)"""

GAP_EVIDENCE = """\
CREATE TABLE gap_evidence (
  gap_id TEXT NOT NULL REFERENCES research_finding(id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES research_finding(id) ON DELETE CASCADE,
  PRIMARY KEY (gap_id, evidence_id)
)"""

INDEXES = (
    "CREATE INDEX idx_reference_annotation_reference ON reference_annotation(reference_id, page)",
    "CREATE INDEX idx_research_finding_reference ON research_finding(reference_id)",
    "CREATE INDEX idx_gap_evidence_evidence ON gap_evidence(evidence_id)",
)


def upgrade() -> None:
    for statement in (REFERENCE_ANNOTATION, RESEARCH_FINDING, GAP_EVIDENCE, *INDEXES):
        op.execute(statement)


def downgrade() -> None:
    for table in ("gap_evidence", "research_finding", "reference_annotation"):
        op.execute(f"DROP TABLE {table}")
