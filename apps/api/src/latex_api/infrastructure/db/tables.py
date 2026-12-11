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

app_setting = Table(
    "app_setting",
    metadata,
    Column("key", Text, primary_key=True),
    Column("value_json", Text, nullable=False),
    Column("updated_at", Text, nullable=False),
)

principal = Table(
    "principal",
    metadata,
    Column("id", Text, primary_key=True),
    Column("kind", Text, nullable=False),
    Column("label", Text, nullable=False),
    Column("project_id", Text),
    Column("token_hash", Text, nullable=False),
    Column("scopes_json", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("expires_at", Text, nullable=False),
    Column("revoked_at", Text),
)

browser_login_code = Table(
    "browser_login_code",
    metadata,
    Column("code_hash", Text, primary_key=True),
    Column("expires_at", Text, nullable=False),
    Column("consumed_at", Text),
)

audit_event = Table(
    "audit_event",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("principal_id", Text),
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
    Column("principal_id", Text),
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
    Column("principal_id", Text, nullable=False),
    Column("expires_at", Text, nullable=False),
    Column("dirty_paths_json", Text, nullable=False),
)

# --- patch proposals (owned by the proposals service, M10-02) ---------------------

patch_proposal = Table(
    "patch_proposal",
    metadata,
    Column("id", Text, primary_key=True),
    Column("project_id", Text, nullable=False),
    Column("proposer_id", Text, nullable=False),
    Column("relative_path", Text, nullable=False),
    Column("base_hash", Text, nullable=False),
    Column("patch_text", Text, nullable=False),
    Column("patch_digest", Text, nullable=False),
    Column("idempotency_key", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("expires_at", Text, nullable=False),
    Column("approved_by", Text),
    Column("approved_at", Text),
    Column("applied_at", Text),
    Column("result_hash", Text),
)
