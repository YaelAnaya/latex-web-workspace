"""SQLAlchemy Core table objects used by repositories.

The DDL itself lives in Alembic migrations (which reproduce docs/schema.sql); these objects
only describe columns for query building. A test checks they match the migrated schema.
"""

from __future__ import annotations

from sqlalchemy import Column, Float, Integer, MetaData, Table, Text

metadata = MetaData()

project = Table(
    "project",
    metadata,
    Column("id", Text, primary_key=True),
    Column("root_relative_path", Text, nullable=False),
    Column("root_key", Text, nullable=False),
    Column("display_name", Text, nullable=False),
    Column("trusted", Integer, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("last_opened_at", Text, nullable=False),
)

project_settings = Table(
    "project_settings",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("root_tex", Text),
    Column("engine", Text, nullable=False),
    Column("auto_build", Integer, nullable=False),
    Column("auto_save", Integer, nullable=False),
    Column("debounce_ms", Integer, nullable=False),
    Column("timeout_seconds", Integer, nullable=False),
)

# --- spaces and project lifecycle (0003, single membership since 0004) ------------

space = Table(
    "space",
    metadata,
    Column("id", Text, primary_key=True),
    Column("name", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
)

# A project is in at most one space: ``project_id`` is UNIQUE (idx_space_project_project).
space_project = Table(
    "space_project",
    metadata,
    Column("space_id", Text, primary_key=True),
    Column("project_id", Text, primary_key=True),
    Column("added_at", Text, nullable=False),
)

project_lifecycle = Table(
    "project_lifecycle",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("archived_at", Text),
    Column("trashed_at", Text),
)

# --- reference library (0005) ------------------------------------------------------------

reference = Table(
    "reference",
    metadata,
    Column("id", Text, primary_key=True),
    Column("citekey", Text, nullable=False),
    Column("citekey_folded", Text, nullable=False),  # UNIQUE
    Column("entry_type", Text, nullable=False),
    Column("fields", Text, nullable=False),  # JSON [[name, rawValue], …]
    Column("doi", Text),
    Column("title", Text),
    Column("author", Text),
    Column("year", Text),
    Column("created_at", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
)

project_reference = Table(
    "project_reference",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("reference_id", Text, primary_key=True),
    Column("added_at", Text, nullable=False),
)

project_library_file = Table(
    "project_library_file",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("path", Text, nullable=False),
    Column("generated_hash", Text),
    Column("generated_at", Text),
)

# --- temporary PDFs of references (0009) ----------------------------------------------------

reference_file = Table(
    "reference_file",
    metadata,
    Column("reference_id", Text, primary_key=True),
    Column("original_name", Text, nullable=False),
    Column("size_bytes", Integer, nullable=False),
    Column("added_at", Text, nullable=False),
    Column("expires_at", Text, nullable=False),
)

# --- organisation of the library (0010) -------------------------------------------------------

collection = Table(
    "collection",
    metadata,
    Column("id", Text, primary_key=True),
    Column("parent_id", Text),
    Column("name", Text, nullable=False),
    Column("name_folded", Text, nullable=False),  # UNIQUE under the same parent
    Column("created_at", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
)

reference_collection = Table(
    "reference_collection",
    metadata,
    Column("reference_id", Text, primary_key=True),
    Column("collection_id", Text, primary_key=True),
)

tag = Table(
    "tag",
    metadata,
    Column("id", Text, primary_key=True),
    Column("name", Text, nullable=False),
    Column("name_folded", Text, nullable=False),  # UNIQUE
    Column("color", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
)

reference_tag = Table(
    "reference_tag",
    metadata,
    Column("reference_id", Text, primary_key=True),
    Column("tag_id", Text, primary_key=True),
)

reference_mark = Table(
    "reference_mark",
    metadata,
    Column("reference_id", Text, primary_key=True),
    Column("favorite", Integer, nullable=False),
    Column("reading_state", Text, nullable=False),
)

proposal_collection = Table(
    "proposal_collection",
    metadata,
    Column("proposal_id", Text, primary_key=True),
    Column("collection_id", Text, nullable=False),
)

# --- annotations and findings (0011) ---------------------------------------------------------

reference_annotation = Table(
    "reference_annotation",
    metadata,
    Column("id", Text, primary_key=True),
    Column("reference_id", Text, nullable=False),
    Column("page", Integer, nullable=False),
    Column("quote", Text, nullable=False),
    Column("prefix", Text, nullable=False),
    Column("suffix", Text, nullable=False),
    Column("comment", Text, nullable=False),
    Column("color", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
)

research_finding = Table(
    "research_finding",
    metadata,
    Column("id", Text, primary_key=True),
    Column("project_id", Text, nullable=False),
    Column("reference_id", Text),
    Column("kind", Text, nullable=False),
    Column("dimension", Text, nullable=False),
    Column("statement", Text, nullable=False),
    Column("quote", Text, nullable=False),
    Column("locator", Text, nullable=False),
    Column("coverage", Text),
    Column("sections", Text, nullable=False),
    Column("counter_search", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("client_label", Text),
    Column("content_hash", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("decided_at", Text),
)

gap_evidence = Table(
    "gap_evidence",
    metadata,
    Column("gap_id", Text, primary_key=True),
    Column("evidence_id", Text, primary_key=True),
)

# --- reference proposals (0007) ----------------------------------------------------------

reference_proposal = Table(
    "reference_proposal",
    metadata,
    Column("id", Text, primary_key=True),
    Column("identity", Text, nullable=False),
    Column("bibtex", Text, nullable=False),
    Column("citekey", Text, nullable=False),
    Column("entry_type", Text, nullable=False),
    Column("fields", Text, nullable=False),  # JSON [[name, rawValue], …]
    Column("doi", Text),
    Column("title", Text),
    Column("author", Text),
    Column("year", Text),
    Column("sources", Text, nullable=False),  # JSON [name, …]
    Column("source_url", Text),
    Column("note", Text),
    Column("client_key", Text, nullable=False),
    Column("client_label", Text),
    Column("status", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("decided_at", Text),
    Column("reference_id", Text),
    Column("project_id", Text),
    Column("session_id", Text),
    Column("query_id", Text),
    Column("import_id", Text),
    Column("classification", Text),
    Column("analysis_level", Text),
    Column("summary", Text),
    Column("keywords", Text),  # JSON [word, …]
    Column("full_text", Text),
    Column("verification", Text),
    Column("retrieved_at", Text),
    Column("original_bibtex", Text),
    Column("decision_reason", Text),
)

research_session = Table(
    "research_session",
    metadata,
    Column("id", Text, primary_key=True),
    Column("project_id", Text, nullable=False),
    Column("name", Text, nullable=False),
    Column("objective", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("databases", Text, nullable=False),  # JSON [name, …]
    Column("year_from", Integer),
    Column("year_to", Integer),
    Column("inclusion_criteria", Text, nullable=False),
    Column("exclusion_criteria", Text, nullable=False),
    Column("notes", Text, nullable=False),
    Column("client_label", Text),
    Column("idempotency_key", Text, nullable=False),
    Column("request_hash", Text, nullable=False),
    Column("revision", Integer, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
    Column("finished_at", Text),
)

research_query = Table(
    "research_query",
    metadata,
    Column("id", Text, primary_key=True),
    Column("session_id", Text, nullable=False),
    Column("database", Text, nullable=False),
    Column("query", Text, nullable=False),
    Column("filters", Text, nullable=False),
    Column("platform_total", Integer),
    Column("examined", Integer, nullable=False),
    Column("note", Text, nullable=False),
    Column("idempotency_key", Text, nullable=False),
    Column("request_hash", Text, nullable=False),
    Column("executed_at", Text, nullable=False),
)

reference_import = Table(
    "reference_import",
    metadata,
    Column("id", Text, primary_key=True),
    Column("project_id", Text, nullable=False),
    Column("session_id", Text),
    Column("query_id", Text),
    Column("idempotency_key", Text, nullable=False),
    Column("request_hash", Text, nullable=False),
    Column("results", Text, nullable=False),  # JSON, one object per item
    Column("duplicates", Integer, nullable=False),
    Column("client_label", Text),
    Column("created_at", Text, nullable=False),
)

app_setting = Table(
    "app_setting",
    metadata,
    Column("key", Text, primary_key=True),
    Column("value_json", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
)

audit_event = Table(
    "audit_event",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("client_kind", Text),
    Column("client_label", Text),
    Column("project_id", Text),
    Column("action", Text, nullable=False),
    Column("outcome", Text, nullable=False),
    Column("request_id", Text, nullable=False),
    Column("metadata_json", Text, nullable=False),
    Column("created_at", Text, nullable=False),
)

# --- builds and artifacts (owned by the build scheduler) -------------------------

build = Table(
    "build",
    metadata,
    Column("id", Text, primary_key=True),
    Column("project_id", Text, nullable=False),
    Column("root_tex", Text, nullable=False),
    Column("engine", Text, nullable=False),
    Column("trigger", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("started_at", Text),
    Column("idempotency_key", Text),
    Column("client_id", Text),
    Column("finished_at", Text),
    Column("exit_code", Integer),
    Column("error_code", Text),
    Column("manifest_key", Text),
    Column("log_key", Text),
    Column("log_truncated", Integer, nullable=False),
)

artifact = Table(
    "artifact",
    metadata,
    Column("id", Text, primary_key=True),
    Column("project_id", Text, nullable=False),
    Column("build_id", Text, nullable=False),
    Column("pdf_key", Text, nullable=False),
    Column("synctex_key", Text),
    Column("pdf_sha256", Text, nullable=False),
    Column("byte_length", Integer, nullable=False),
    Column("server_validated", Integer, nullable=False),
    Column("created_at", Text, nullable=False),
)

last_good_artifact = Table(
    "last_good_artifact",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("artifact_id", Text, nullable=False),
)

# --- editor state (M2-05) ---------------------------------------------------------

session = Table(
    "session",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("active_path", Text),
    Column("layout_json", Text, nullable=False),
    Column("viewer_json", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
)

session_tab = Table(
    "session_tab",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("relative_path", Text, primary_key=True),
    Column("tab_order", Integer, nullable=False),
    Column("cursor_line", Integer, nullable=False),
    Column("cursor_character", Integer, nullable=False),
    Column("scroll_top", Float, nullable=False),
)

draft = Table(
    "draft",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("relative_path", Text, primary_key=True),
    Column("base_hash", Text),
    Column("content", Text, nullable=False),
    Column("eol", Text, nullable=False),
    Column("bom", Integer, nullable=False),
    Column("editor_generation", Text, nullable=False),
    Column("buffer_version", Integer, nullable=False),
    Column("updated_at", Text, nullable=False),
)

editor_lease = Table(
    "editor_lease",
    metadata,
    Column("project_id", Text, primary_key=True),
    Column("generation", Text, nullable=False),
    Column("expires_at", Text, nullable=False),
    Column("dirty_paths_json", Text, nullable=False),
)

# --- patch proposals (owned by the proposals service, M10-02) ---------------------

patch_proposal = Table(
    "patch_proposal",
    metadata,
    Column("id", Text, primary_key=True),
    Column("project_id", Text, nullable=False),
    Column("client_id", Text, nullable=False),
    Column("client_kind", Text),
    Column("client_label", Text),
    Column("relative_path", Text, nullable=False),
    Column("base_hash", Text, nullable=False),
    Column("patch_text", Text, nullable=False),
    Column("patch_digest", Text, nullable=False),
    Column("idempotency_key", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("expires_at", Text, nullable=False),
    Column("approved_by_kind", Text),
    Column("approved_by_label", Text),
    Column("approved_at", Text),
    Column("applied_at", Text),
    Column("result_hash", Text),
)
