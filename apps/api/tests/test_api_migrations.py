from __future__ import annotations

import re
import sqlite3
from pathlib import Path

import pytest
from api_helpers import REPO_ROOT
from sqlalchemy import inspect

from latex_api.infrastructure.db import migrate
from latex_api.infrastructure.db.backup import RestoreError, backup_database, restore_database
from latex_api.infrastructure.db.engine import create_sqlite_engine
from latex_api.infrastructure.db.tables import metadata

SCHEMA_SQL = REPO_ROOT / "docs" / "schema.sql"
HEAD = "0008_research_sessions"
V4 = "0004_single_workspace"


def _normalize(sql: str) -> str:
    # ``ALTER TABLE … ADD COLUMN`` leaves its own spacing around commas and parentheses.
    return re.sub(r"\s*([(),])\s*", r"\1", re.sub(r"\s+", " ", sql)).strip()


def _master(conn: sqlite3.Connection) -> list[tuple[str, str, str, str]]:
    rows = conn.execute(
        "SELECT type, name, tbl_name, sql FROM sqlite_master "
        "WHERE name NOT LIKE 'sqlite_%' AND name != 'alembic_version' ORDER BY type, name"
    ).fetchall()
    return [(t, n, tb, _normalize(s or "")) for t, n, tb, s in rows]


@pytest.fixture
def engine(tmp_path: Path):
    eng = create_sqlite_engine(tmp_path / "db.sqlite")
    yield eng
    eng.dispose()


def test_upgrade_reproduces_reference_ddl(engine, tmp_path: Path) -> None:
    migrate.upgrade(engine)
    reference = sqlite3.connect(tmp_path / "ref.sqlite")
    reference.executescript(SCHEMA_SQL.read_text())
    migrated = sqlite3.connect(tmp_path / "db.sqlite")
    expected = _master(reference)
    assert len(expected) == 34  # 22 tables + 12 indexes (autoindexes excluded)
    assert _master(migrated) == expected
    assert migrate.current_revision(engine) == migrate.head_revision() == HEAD


def test_core_tables_match_migrated_columns(engine) -> None:
    migrate.upgrade(engine)
    insp = inspect(engine)
    for table in metadata.tables.values():
        reflected = {c["name"] for c in insp.get_columns(table.name)}
        assert reflected == {c.name for c in table.columns}, table.name


def test_pragmas_applied_per_connection(engine) -> None:
    migrate.upgrade(engine)
    for _ in range(2):
        with engine.connect() as conn:
            assert conn.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
            assert conn.exec_driver_sql("PRAGMA journal_mode").scalar() == "wal"
            assert conn.exec_driver_sql("PRAGMA busy_timeout").scalar() == 5000


def test_foreign_keys_enforced(engine) -> None:
    migrate.upgrade(engine)
    with engine.connect() as conn, pytest.raises(Exception, match="FOREIGN KEY"):
        with conn.begin():
            conn.exec_driver_sql("INSERT INTO project_settings(project_id) VALUES ('missing')")


def test_downgrade_and_reupgrade(engine) -> None:
    migrate.upgrade(engine)
    migrate.downgrade(engine, "base")
    with engine.connect() as conn:
        names = (
            conn.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
            .scalars()
            .all()
        )
    assert set(names) <= {"alembic_version"}
    migrate.upgrade(engine)
    migrate.upgrade(engine)  # idempotent at head
    assert migrate.current_revision(engine) == HEAD


def test_restart_keeps_data(tmp_path: Path) -> None:
    eng = create_sqlite_engine(tmp_path / "db.sqlite")
    migrate.upgrade(eng)
    with eng.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO app_setting(key, value_json, updated_at) VALUES ('k', '{}', 'now')"
        )
    eng.dispose()
    eng2 = create_sqlite_engine(tmp_path / "db.sqlite")
    migrate.upgrade(eng2)
    with eng2.connect() as conn:
        assert conn.exec_driver_sql("SELECT count(*) FROM app_setting").scalar() == 1
    eng2.dispose()


def test_backup_uses_consistent_copy(engine, tmp_path: Path) -> None:
    migrate.upgrade(engine)
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO app_setting(key, value_json, updated_at) VALUES ('a', '[1]', 'now')"
        )
    # keep a connection open (WAL not checkpointed) while backing up
    with engine.connect():
        out = backup_database(tmp_path / "db.sqlite", tmp_path / "backups" / "b.sqlite")
    copy = sqlite3.connect(out)
    assert copy.execute("SELECT value_json FROM app_setting WHERE key='a'").fetchone() == ("[1]",)
    assert copy.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    with pytest.raises(FileExistsError):
        backup_database(tmp_path / "db.sqlite", out)


def _setting(path: Path, key: str) -> tuple | None:
    conn = sqlite3.connect(path)
    try:
        return conn.execute("SELECT value_json FROM app_setting WHERE key=?", (key,)).fetchone()
    finally:
        conn.close()


def test_restore_replaces_database_and_keeps_previous(engine, tmp_path: Path) -> None:
    live = tmp_path / "db.sqlite"
    migrate.upgrade(engine)
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO app_setting(key, value_json, updated_at) VALUES ('a', '\"old\"', 'now')"
        )
    backup = backup_database(live, tmp_path / "backups" / "b.sqlite")
    with engine.begin() as conn:
        conn.exec_driver_sql("UPDATE app_setting SET value_json='\"new\"' WHERE key='a'")
    engine.dispose()  # the instance is stopped; the WAL may still hold the last write

    result = restore_database(backup, live)

    assert result["revision"] == HEAD
    assert _setting(live, "a") == ('"old"',)
    assert not live.with_name(live.name + "-wal").exists()
    previous = Path(result["previous"])
    assert previous.name.startswith("db.sqlite.pre-restore-")
    assert _setting(previous, "a") == ('"new"',)  # the WAL write was kept in the safety copy
    assert oct(live.stat().st_mode & 0o777) == "0o600"
    # the next start applies pending migrations as usual
    eng = create_sqlite_engine(live)
    try:
        migrate.upgrade(eng)
        assert migrate.current_revision(eng) == HEAD
    finally:
        eng.dispose()


def test_restore_into_empty_state(tmp_path: Path, engine) -> None:
    migrate.upgrade(engine)
    engine.dispose()
    backup = backup_database(tmp_path / "db.sqlite", tmp_path / "b.sqlite")
    result = restore_database(backup, tmp_path / "fresh" / "latexws.sqlite")
    assert result["previous"] is None
    assert (tmp_path / "fresh" / "latexws.sqlite").is_file()


def test_restore_rejects_invalid_backups_without_touching_the_database(
    engine, tmp_path: Path
) -> None:
    live = tmp_path / "db.sqlite"
    migrate.upgrade(engine)
    engine.dispose()
    before = live.read_bytes()

    garbage = tmp_path / "garbage.sqlite"
    garbage.write_bytes(b"not a database at all" * 100)
    with pytest.raises(RestoreError, match="not a valid SQLite database"):
        restore_database(garbage, live)

    foreign = tmp_path / "foreign.sqlite"
    sqlite3.connect(foreign).execute("CREATE TABLE t(x)").connection.close()
    with pytest.raises(RestoreError, match="no schema revision"):
        restore_database(foreign, live)

    newer = backup_database(live, tmp_path / "newer.sqlite")
    conn = sqlite3.connect(newer)
    conn.execute("UPDATE alembic_version SET version_num='9999_future'")
    conn.commit()
    conn.close()
    with pytest.raises(RestoreError, match="unknown to this version"):
        restore_database(newer, live)

    with pytest.raises(FileNotFoundError):
        restore_database(tmp_path / "missing.sqlite", live)
    assert live.read_bytes() == before
    assert not list(tmp_path.glob("db.sqlite.pre-restore-*"))


# -- 0001 → 0002: principals and login codes go away (ADR-0006) ------------------------------

PID = "11111111-1111-4111-8111-111111111111"
BUILD = "22222222-2222-4222-8222-222222222222"
ARTIFACT = "33333333-3333-4333-8333-333333333333"
PROPOSAL = "44444444-4444-4444-8444-444444444444"
P_BROWSER, P_CLI, P_MCP = "p-browser", "p-cli", "p-mcp"
T = "2026-12-10T10:00:00.000000Z"


def _seed_v1(conn) -> None:  # noqa: ANN001 - SQLAlchemy connection
    def sql(statement: str, *params: object) -> None:
        conn.exec_driver_sql(statement, params)

    sql(
        "INSERT INTO project VALUES (?, 'paper', 'paper', 'Paper', 1, ?, ?)",
        PID,
        T,
        T,
    )
    sql("INSERT INTO project_settings(project_id) VALUES (?)", PID)
    for pid, kind, label, project in (
        (P_BROWSER, "browser", "Browser session", None),
        (P_CLI, "cli", "dev launcher", None),
        (P_MCP, "mcp", "claude", PID),
    ):
        sql(
            "INSERT INTO principal VALUES (?, ?, ?, ?, ?, '[\"admin\"]', ?, ?, NULL)",
            pid,
            kind,
            label,
            project,
            "hash-" + pid,
            T,
            T,
        )
    sql("INSERT INTO browser_login_code VALUES ('code-hash', ?, NULL)", T)
    sql(
        "INSERT INTO build(id, project_id, root_tex, engine, trigger, status, created_at, "
        "idempotency_key, principal_id, log_truncated) "
        "VALUES (?, ?, 'main.tex', 'pdflatex', 'mcp', 'succeeded', ?, 'k1', ?, 0)",
        BUILD,
        PID,
        T,
        P_MCP,
    )
    sql(
        "INSERT INTO artifact VALUES (?, ?, ?, 'pdf-key', NULL, ?, 10, 1, ?)",
        ARTIFACT,
        PID,
        BUILD,
        "a" * 64,
        T,
    )
    sql("INSERT INTO last_good_artifact VALUES (?, ?)", PID, ARTIFACT)
    sql("INSERT INTO editor_lease VALUES (?, 'gen-1', ?, ?, '[\"main.tex\"]')", PID, P_BROWSER, T)
    sql(
        "INSERT INTO patch_proposal VALUES (?, ?, ?, 'main.tex', ?, '--- a', ?, 'idem', "
        "'approved', ?, ?, ?, ?, NULL, NULL)",
        PROPOSAL,
        PID,
        P_MCP,
        "b" * 64,
        "c" * 64,
        T,
        T,
        P_BROWSER,
        T,
    )
    for i, principal in enumerate((P_CLI, P_BROWSER, None, P_MCP), start=1):
        sql(
            "INSERT INTO audit_event(id, principal_id, project_id, action, outcome, request_id, "
            "metadata_json, created_at) VALUES (?, ?, ?, 'a', 'success', 'r', '{}', ?)",
            i * 10,
            principal,
            PID,
            T,
        )


def test_upgrade_from_0001_preserves_data(engine) -> None:
    migrate.upgrade(engine, "0001_initial")
    with engine.begin() as conn:
        _seed_v1(conn)
    migrate.upgrade(engine)
    assert migrate.current_revision(engine) == HEAD
    with engine.connect() as conn:

        def rows(statement: str) -> list[tuple]:
            return [tuple(r) for r in conn.exec_driver_sql(statement)]

        tables = {r[0] for r in rows("SELECT name FROM sqlite_master WHERE type='table'")}
        assert not {"principal", "browser_login_code"} & tables
        assert not [t for t in tables if t.startswith("_old_")]
        # builds keep their artifacts (artifact cascades from build: never rebuilt)
        assert rows("SELECT id, client_id, idempotency_key, trigger FROM build") == [
            (BUILD, P_MCP, "k1", "mcp")
        ]
        assert rows("SELECT id, build_id FROM artifact") == [(ARTIFACT, BUILD)]
        assert rows("SELECT artifact_id FROM last_good_artifact") == [(ARTIFACT,)]
        # the lease keeps its generation and dirty paths, minus the principal
        assert rows("SELECT * FROM editor_lease") == [(PID, "gen-1", T, '["main.tex"]')]
        # proposals: proposer/approver kinds and labels copied, browser -> web
        assert rows(
            "SELECT id, client_id, client_kind, client_label, status, approved_by_kind, "
            "approved_by_label, approved_at, patch_digest FROM patch_proposal"
        ) == [(PROPOSAL, P_MCP, "mcp", "claude", "approved", "web", "Browser session", T, "c" * 64)]
        # audit rows keep ids (activity cursor) and get the actor's kind/label
        assert rows("SELECT id, client_kind, client_label FROM audit_event ORDER BY id") == [
            (10, "cli", "dev launcher"),
            (20, "web", "Browser session"),
            (30, None, None),
            (40, "mcp", "claude"),
        ]
        assert conn.exec_driver_sql("PRAGMA foreign_key_check").all() == []
        assert conn.exec_driver_sql("PRAGMA integrity_check").scalar() == "ok"
    # new audit rows continue after the preserved ids
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO audit_event(client_kind, project_id, action, outcome, request_id, "
            "metadata_json, created_at) VALUES ('cli', ?, 'b', 'success', 'r', '{}', ?)",
            (PID, T),
        )
        assert conn.exec_driver_sql("SELECT max(id) FROM audit_event").scalar() == 41


def test_upgraded_database_matches_reference_ddl(engine, tmp_path: Path) -> None:
    migrate.upgrade(engine, "0001_initial")
    with engine.begin() as conn:
        _seed_v1(conn)
    migrate.upgrade(engine)
    reference = sqlite3.connect(tmp_path / "ref.sqlite")
    reference.executescript(SCHEMA_SQL.read_text())
    assert _master(sqlite3.connect(tmp_path / "db.sqlite")) == _master(reference)


def test_downgrade_to_0001_is_lossy_but_consistent(engine) -> None:
    migrate.upgrade(engine, "0001_initial")
    with engine.begin() as conn:
        _seed_v1(conn)
    migrate.upgrade(engine)
    migrate.downgrade(engine, "0001_initial")
    with engine.connect() as conn:
        assert conn.exec_driver_sql("SELECT count(*) FROM principal").scalar() == 0
        assert conn.exec_driver_sql("SELECT count(*) FROM patch_proposal").scalar() == 0
        assert conn.exec_driver_sql("SELECT count(*) FROM editor_lease").scalar() == 0
        assert conn.exec_driver_sql("SELECT count(*) FROM audit_event").scalar() == 4
        assert conn.exec_driver_sql("SELECT principal_id FROM build").scalar() == P_MCP
        assert conn.exec_driver_sql("PRAGMA foreign_key_check").all() == []
    migrate.upgrade(engine)
    assert migrate.current_revision(engine) == HEAD


# -- 0003 → 0004: a project belongs to at most one workspace -------------------------------------


def _seed_v3_memberships(conn) -> None:  # noqa: ANN001 - SQLAlchemy connection
    def sql(statement: str, *params: object) -> None:
        conn.exec_driver_sql(statement, params)

    for pid in ("p1", "p2", "p3", "p4"):
        sql(
            "INSERT INTO project VALUES (?, ?, ?, ?, 0, ?, ?)",
            pid,
            pid,
            pid,
            pid,
            T,
            T,
        )
    for wid in ("w-a", "w-b", "w-c"):
        sql("INSERT INTO workspace VALUES (?, ?, ?, ?)", wid, wid, T, T)
    early, late = "2026-12-01T00:00:00.000000Z", "2026-12-02T00:00:00.000000Z"
    for wid, pid, added in (
        ("w-c", "p1", early),  # earliest wins even with the highest workspace id
        ("w-a", "p1", late),
        ("w-b", "p1", late),
        ("w-b", "p2", early),  # same timestamp: the lowest workspace id wins
        ("w-a", "p2", early),
        ("w-c", "p3", late),  # a single membership is untouched
    ):
        sql("INSERT INTO workspace_project VALUES (?, ?, ?)", wid, pid, added)


def test_0004_collapses_multi_memberships_and_enforces_uniqueness(engine) -> None:
    migrate.upgrade(engine, "0003_workspaces")
    with engine.begin() as conn:
        _seed_v3_memberships(conn)
    migrate.upgrade(engine, V4)
    assert migrate.current_revision(engine) == V4
    with engine.connect() as conn:
        rows = [
            tuple(r)
            for r in conn.exec_driver_sql(
                "SELECT project_id, workspace_id, added_at FROM workspace_project "
                "ORDER BY project_id"
            )
        ]
        assert rows == [
            ("p1", "w-c", "2026-12-01T00:00:00.000000Z"),
            ("p2", "w-a", "2026-12-01T00:00:00.000000Z"),
            ("p3", "w-c", "2026-12-02T00:00:00.000000Z"),
        ]
        assert conn.exec_driver_sql("PRAGMA foreign_key_check").all() == []
    with engine.connect() as conn, pytest.raises(Exception, match="UNIQUE"):
        with conn.begin():
            conn.exec_driver_sql("INSERT INTO workspace_project VALUES ('w-b', 'p3', 'now')")


def test_0004_downgrade_relaxes_the_index_and_keeps_rows(engine) -> None:
    migrate.upgrade(engine, "0003_workspaces")
    with engine.begin() as conn:
        _seed_v3_memberships(conn)
    migrate.upgrade(engine, V4)
    migrate.downgrade(engine, "0003_workspaces")
    with engine.begin() as conn:
        assert conn.exec_driver_sql("SELECT count(*) FROM workspace_project").scalar() == 3
        conn.exec_driver_sql("INSERT INTO workspace_project VALUES ('w-b', 'p3', 'now')")
    migrate.upgrade(engine, V4)  # collapses again
    assert migrate.current_revision(engine) == V4


# -- 0005: reference library -----------------------------------------------------------------------


def _seed_library(conn) -> None:  # noqa: ANN001 - SQLAlchemy connection
    def sql(statement: str, *params: object) -> None:
        conn.exec_driver_sql(statement, params)

    sql("INSERT INTO project VALUES ('p1', 'p1', 'p1', 'p1', 0, ?, ?)", T, T)
    sql(
        "INSERT INTO reference(id, citekey, citekey_folded, entry_type, fields, created_at, "
        "updated_at) VALUES ('r1', 'Knuth84', 'knuth84', 'book', '[[\"year\", \"1984\"]]', ?, ?)",
        T,
        T,
    )
    sql("INSERT INTO project_reference VALUES ('p1', 'r1', ?)", T)
    sql("INSERT INTO project_library_file(project_id, generated_hash) VALUES ('p1', 'h')")


def test_0005_library_tables_constraints_and_cascades(engine) -> None:
    migrate.upgrade(engine)
    with engine.begin() as conn:
        _seed_library(conn)
        assert (
            conn.exec_driver_sql("SELECT path FROM project_library_file").scalar() == "pliego.bib"
        )
    for bad in (
        # citekeys are unique ignoring case (folded column)
        "INSERT INTO reference(id, citekey, citekey_folded, entry_type, fields, created_at, "
        "updated_at) VALUES ('r2', 'KNUTH84', 'knuth84', 'book', '[]', 't', 't')",
        # fields must be JSON
        "INSERT INTO reference(id, citekey, citekey_folded, entry_type, fields, created_at, "
        "updated_at) VALUES ('r3', 'x', 'x', 'book', 'not json', 't', 't')",
        # usage needs an existing reference
        "INSERT INTO project_reference VALUES ('p1', 'missing', 't')",
    ):
        with engine.connect() as conn, pytest.raises(Exception, match="UNIQUE|CHECK|FOREIGN"):
            with conn.begin():
                conn.exec_driver_sql(bad)
    with engine.begin() as conn:
        conn.exec_driver_sql("DELETE FROM reference WHERE id = 'r1'")
        assert conn.exec_driver_sql("SELECT count(*) FROM project_reference").scalar() == 0
        conn.exec_driver_sql("DELETE FROM project WHERE id = 'p1'")
        assert conn.exec_driver_sql("SELECT count(*) FROM project_library_file").scalar() == 0


def test_0005_downgrade_drops_the_library(engine) -> None:
    migrate.upgrade(engine)
    with engine.begin() as conn:
        _seed_library(conn)
    migrate.downgrade(engine, "0004_single_workspace")
    with engine.connect() as conn:
        names = set(
            conn.exec_driver_sql("SELECT name FROM sqlite_master WHERE type='table'").scalars()
        )
        assert not names & {"reference", "project_reference", "project_library_file"}
        assert conn.exec_driver_sql("SELECT count(*) FROM project").scalar() == 1
    migrate.upgrade(engine)
    assert migrate.current_revision(engine) == HEAD


# -- 0006: workspaces renamed to spaces ------------------------------------------------------------


def _seed_v5_workspaces(conn) -> None:  # noqa: ANN001 - SQLAlchemy connection
    def sql(statement: str, *params: object) -> None:
        conn.exec_driver_sql(statement, params)

    for pid in ("p1", "p2"):
        sql("INSERT INTO project VALUES (?, ?, ?, ?, 0, ?, ?)", pid, pid, pid, pid, T, T)
    sql("INSERT INTO workspace VALUES ('w1', 'Tesis', ?, ?)", T, T)
    sql("INSERT INTO workspace VALUES ('w2', 'Cursos', ?, ?)", T, T)
    sql("INSERT INTO workspace_project VALUES ('w1', 'p1', ?)", T)
    for action in ("workspace.create", "workspace.add_project", "project.create"):
        sql(
            "INSERT INTO audit_event(client_kind, action, outcome, request_id, metadata_json, "
            "created_at) VALUES ('web', ?, 'ok', 'r', '{}', ?)",
            action,
            T,
        )


def _audit_actions(conn) -> list[str]:  # noqa: ANN001 - SQLAlchemy connection
    return [r[0] for r in conn.exec_driver_sql("SELECT action FROM audit_event ORDER BY id")]


def test_0006_renames_workspaces_to_spaces_and_keeps_every_row(engine) -> None:
    migrate.upgrade(engine, "0005_library")
    with engine.begin() as conn:
        _seed_v5_workspaces(conn)
    migrate.upgrade(engine)
    assert migrate.current_revision(engine) == HEAD
    with engine.connect() as conn:
        assert [
            tuple(r) for r in conn.exec_driver_sql("SELECT id, name FROM space ORDER BY id")
        ] == [
            ("w1", "Tesis"),
            ("w2", "Cursos"),
        ]
        members = conn.exec_driver_sql("SELECT space_id, project_id, added_at FROM space_project")
        assert [tuple(r) for r in members] == [("w1", "p1", T)]
        assert _audit_actions(conn) == ["space.create", "space.add_project", "project.create"]
        tables = {r[0] for r in conn.exec_driver_sql("SELECT name FROM sqlite_master")}
        assert not {"workspace", "workspace_project"} & tables
        assert conn.exec_driver_sql("PRAGMA foreign_key_check").all() == []
    # the rules of 0003/0004 survive the rename: unique name, one space per project, cascades
    with engine.connect() as conn, pytest.raises(Exception, match="UNIQUE"):
        with conn.begin():
            conn.exec_driver_sql("INSERT INTO space VALUES ('w3', 'tesis', 'now', 'now')")
    with engine.connect() as conn, pytest.raises(Exception, match="UNIQUE"):
        with conn.begin():
            conn.exec_driver_sql("INSERT INTO space_project VALUES ('w2', 'p1', 'now')")
    with engine.begin() as conn:
        conn.exec_driver_sql("DELETE FROM space WHERE id = 'w1'")
        assert conn.exec_driver_sql("SELECT count(*) FROM space_project").scalar() == 0
        assert conn.exec_driver_sql("SELECT count(*) FROM project").scalar() == 2


def test_0006_downgrade_restores_the_old_names_and_rows(engine) -> None:
    migrate.upgrade(engine, "0005_library")
    with engine.begin() as conn:
        _seed_v5_workspaces(conn)
    migrate.upgrade(engine)
    migrate.downgrade(engine, "0005_library")
    with engine.connect() as conn:
        assert conn.exec_driver_sql("SELECT count(*) FROM workspace").scalar() == 2
        rows = conn.exec_driver_sql("SELECT workspace_id, project_id FROM workspace_project")
        assert [tuple(r) for r in rows] == [("w1", "p1")]
        assert _audit_actions(conn) == [
            "workspace.create",
            "workspace.add_project",
            "project.create",
        ]
    migrate.upgrade(engine)
    assert migrate.current_revision(engine) == HEAD


def test_0008_keeps_the_proposals_both_ways(engine) -> None:
    migrate.upgrade(engine, "0007_reference_proposals")
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO reference_proposal (id, identity, bibtex, citekey, entry_type, fields, "
            "sources, client_key, status, created_at) VALUES "
            "('p1', 'doi:1', '@misc{a}', 'a', 'misc', '[]', '[\"scopus\"]', 'k', 'pending', 't')"
        )
    query = "SELECT id, identity, status FROM reference_proposal"
    migrate.upgrade(engine)
    with engine.connect() as conn:
        assert conn.exec_driver_sql(query).all() == [("p1", "doi:1", "pending")]
        assert conn.exec_driver_sql("SELECT session_id FROM reference_proposal").scalar() is None
    migrate.downgrade(engine, "0007_reference_proposals")
    with engine.connect() as conn:
        assert conn.exec_driver_sql(query).all() == [("p1", "doi:1", "pending")]
        with pytest.raises(Exception, match="UNIQUE"):  # one pending proposal per article
            conn.exec_driver_sql(
                "INSERT INTO reference_proposal SELECT 'p2', identity, bibtex, citekey, "
                "entry_type, fields, doi, title, author, year, sources, source_url, note, "
                "client_key, client_label, status, created_at, decided_at, reference_id "
                "FROM reference_proposal"
            )
    migrate.upgrade(engine)
    assert migrate.current_revision(engine) == HEAD
