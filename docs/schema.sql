-- SQLite reference DDL at Alembic head (0007_reference_proposals); tests/test_api_migrations.py
-- checks the migrated sqlite_master against this file. No credentials are stored (ADR-0006).
PRAGMA foreign_keys = ON;
CREATE TABLE project (
  id TEXT PRIMARY KEY NOT NULL,
  root_relative_path TEXT NOT NULL,
  root_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  trusted INTEGER NOT NULL DEFAULT 0 CHECK (trusted IN (0,1)),
  created_at TEXT NOT NULL,
  last_opened_at TEXT NOT NULL
);
CREATE TABLE project_settings (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  root_tex TEXT,
  engine TEXT NOT NULL DEFAULT 'pdflatex' CHECK (engine IN ('pdflatex','xelatex','lualatex')),
  auto_build INTEGER NOT NULL DEFAULT 0 CHECK (auto_build IN (0,1)),
  auto_save INTEGER NOT NULL DEFAULT 0 CHECK (auto_save IN (0,1)),
  debounce_ms INTEGER NOT NULL DEFAULT 800 CHECK (debounce_ms BETWEEN 300 AND 3000),
  timeout_seconds INTEGER NOT NULL DEFAULT 120 CHECK (timeout_seconds BETWEEN 30 AND 600)
);
CREATE TABLE app_setting (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL
);
CREATE TABLE session (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  active_path TEXT,
  layout_json TEXT NOT NULL CHECK (json_valid(layout_json)),
  viewer_json TEXT NOT NULL CHECK (json_valid(viewer_json)),
  updated_at TEXT NOT NULL
);
CREATE TABLE session_tab (
  project_id TEXT NOT NULL REFERENCES session(project_id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  tab_order INTEGER NOT NULL CHECK (tab_order >= 0),
  cursor_line INTEGER NOT NULL CHECK (cursor_line >= 0),
  cursor_character INTEGER NOT NULL CHECK (cursor_character >= 0),
  scroll_top REAL NOT NULL DEFAULT 0 CHECK (scroll_top >= 0),
  PRIMARY KEY (project_id, relative_path),
  UNIQUE (project_id, tab_order)
);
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
);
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
  client_id TEXT,
  finished_at TEXT,
  exit_code INTEGER,
  error_code TEXT,
  manifest_key TEXT,
  log_key TEXT,
  log_truncated INTEGER NOT NULL DEFAULT 0 CHECK (log_truncated IN (0,1)),
  UNIQUE (project_id, id),
  UNIQUE (project_id, client_id, idempotency_key)
);
CREATE INDEX idx_build_recent ON build(project_id, created_at DESC);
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
);
CREATE TABLE last_good_artifact (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  artifact_id TEXT NOT NULL,
  FOREIGN KEY (project_id,artifact_id) REFERENCES artifact(project_id,id) ON DELETE CASCADE
);
CREATE TABLE editor_lease (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  dirty_paths_json TEXT NOT NULL CHECK (json_valid(dirty_paths_json))
);
CREATE TABLE patch_proposal (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  client_kind TEXT CHECK (client_kind IN ('web','cli','mcp')),
  client_label TEXT,
  relative_path TEXT NOT NULL,
  base_hash TEXT NOT NULL,
  patch_text TEXT NOT NULL,
  patch_digest TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired','applying','applied','conflict','interrupted')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_by_kind TEXT CHECK (approved_by_kind IN ('web','cli','mcp')),
  approved_by_label TEXT,
  approved_at TEXT,
  applied_at TEXT,
  result_hash TEXT,
  UNIQUE(project_id, client_id, idempotency_key)
);
CREATE TABLE audit_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_kind TEXT CHECK (client_kind IN ('web','cli','mcp')),
  client_label TEXT,
  project_id TEXT REFERENCES project(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  request_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_project ON audit_event(project_id, created_at DESC);
CREATE INDEX idx_proposal_pending ON patch_proposal(project_id, status, expires_at);
CREATE TABLE space (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_space_name ON space(name COLLATE NOCASE);
CREATE TABLE space_project (
  space_id TEXT NOT NULL REFERENCES space(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (space_id, project_id)
);
CREATE UNIQUE INDEX idx_space_project_project ON space_project(project_id);
CREATE TABLE project_lifecycle (
  project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  archived_at TEXT,
  trashed_at TEXT
);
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
);
CREATE INDEX idx_reference_doi ON reference(doi);
CREATE TABLE project_reference (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  reference_id TEXT NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (project_id, reference_id)
);
CREATE INDEX idx_project_reference_reference ON project_reference(reference_id);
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
);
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
);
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
);
CREATE INDEX idx_research_session_project ON research_session(project_id, updated_at DESC);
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
  reference_id TEXT REFERENCES reference(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES project(id) ON DELETE SET NULL,
  session_id TEXT REFERENCES research_session(id) ON DELETE SET NULL,
  query_id TEXT REFERENCES research_query(id) ON DELETE SET NULL,
  import_id TEXT REFERENCES reference_import(id) ON DELETE SET NULL,
  classification TEXT,
  analysis_level TEXT,
  summary TEXT,
  keywords TEXT,
  full_text TEXT,
  verification TEXT,
  retrieved_at TEXT,
  original_bibtex TEXT,
  decision_reason TEXT);
CREATE UNIQUE INDEX idx_reference_proposal_pending ON reference_proposal(identity) WHERE status = 'pending';
CREATE INDEX idx_reference_proposal_status ON reference_proposal(status, created_at DESC);
CREATE INDEX idx_reference_proposal_session ON reference_proposal(session_id);
CREATE INDEX idx_reference_proposal_import ON reference_proposal(import_id);
CREATE TABLE project_library_file (
  project_id TEXT PRIMARY KEY NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  path TEXT NOT NULL DEFAULT 'pliego.bib',
  generated_hash TEXT,
  generated_at TEXT
);
CREATE TABLE reference_file (
  reference_id TEXT PRIMARY KEY NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  added_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE collection (
  id TEXT PRIMARY KEY NOT NULL,
  parent_id TEXT REFERENCES collection(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_folded TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE reference_collection (
  reference_id TEXT NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  collection_id TEXT NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
  PRIMARY KEY (reference_id, collection_id)
);
CREATE TABLE tag (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  name_folded TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE reference_tag (
  reference_id TEXT NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  PRIMARY KEY (reference_id, tag_id)
);
CREATE TABLE reference_mark (
  reference_id TEXT PRIMARY KEY NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  favorite INTEGER NOT NULL CHECK (favorite IN (0,1)),
  reading_state TEXT NOT NULL CHECK (reading_state IN ('unread','reading','read'))
);
CREATE TABLE proposal_collection (
  proposal_id TEXT PRIMARY KEY NOT NULL REFERENCES reference_proposal(id) ON DELETE CASCADE,
  collection_id TEXT NOT NULL REFERENCES collection(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_collection_name ON collection(COALESCE(parent_id, ''), name_folded);
CREATE INDEX idx_reference_collection_collection ON reference_collection(collection_id);
CREATE INDEX idx_reference_tag_tag ON reference_tag(tag_id);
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
);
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
);
CREATE TABLE gap_evidence (
  gap_id TEXT NOT NULL REFERENCES research_finding(id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES research_finding(id) ON DELETE CASCADE,
  PRIMARY KEY (gap_id, evidence_id)
);
CREATE INDEX idx_reference_annotation_reference ON reference_annotation(reference_id, page);
CREATE INDEX idx_research_finding_reference ON research_finding(reference_id);
CREATE INDEX idx_gap_evidence_evidence ON gap_evidence(evidence_id);
