"""The spool contract itself (packages/contracts)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from latexws_contracts import spool
from pydantic import ValidationError

SHA = "a" * 64


def build_doc(**over: object) -> dict[str, object]:
    doc: dict[str, object] = {
        "schemaVersion": 1,
        "jobId": "0b0f6e2c-1111-4222-8333-444455556666",
        "kind": "build",
        "projectId": "p1",
        "timeoutSeconds": 120,
        "rootTex": "main.tex",
        "engine": "pdflatex",
        "policyVersion": 1,
        "files": [{"path": "main.tex", "sha256": SHA, "size": 3}],
    }
    doc.update(over)
    return doc


def test_build_manifest_round_trip() -> None:
    ready = spool.ReadyManifest.model_validate(build_doc())
    assert ready.kind is spool.JobKind.BUILD and ready.engine is spool.Engine.PDFLATEX
    again = spool.ReadyManifest.model_validate_json(ready.model_dump_json(by_alias=True))
    assert again == ready


@pytest.mark.parametrize(
    "mutation",
    [
        {"schemaVersion": 2},
        {"engine": "latex"},
        {"kind": "other"},
        {"jobId": "../x"},
        {"files": []},
        {"files": [{"path": "a", "sha256": "xyz", "size": 1}]},
        {"files": [{"path": "a", "sha256": SHA, "size": -1}]},
        {"surprise": True},
        {"sync": {"direction": "inverse", "page": 1, "x": 1, "y": 1}},
        {"timeoutSeconds": 0},
    ],
)
def test_build_manifest_rejects(mutation: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        spool.ReadyManifest.model_validate(build_doc(**mutation))


def test_sync_manifest_variants() -> None:
    base = {
        "schemaVersion": 1,
        "jobId": "j2",
        "kind": "sync",
        "projectId": "p1",
        "policyVersion": 1,
        "buildJobId": "j1",
    }
    fwd = spool.ReadyManifest.model_validate(
        base
        | {
            "sync": {
                "direction": "forward",
                "path": "a.tex",
                "position": {"line": 3, "character": 0},
                "diskHash": SHA,
            }
        }
    )
    assert isinstance(fwd.sync, spool.ForwardSyncInput)
    inv = spool.ReadyManifest.model_validate(
        base | {"sync": {"direction": "inverse", "page": 2, "x": 10.5, "y": 20}}
    )
    assert isinstance(inv.sync, spool.InverseSyncInput) and inv.sync.page == 2
    with pytest.raises(ValidationError):
        spool.ReadyManifest.model_validate(base)  # no sync input
    with pytest.raises(ValidationError):
        spool.ReadyManifest.model_validate(
            base | {"sync": {"direction": "inverse", "page": 0, "x": 1, "y": 1}}
        )
    with pytest.raises(ValidationError):
        spool.ReadyManifest.model_validate(
            base
            | {
                "sync": {
                    "direction": "forward",
                    "path": "a",
                    "position": {"line": -1, "character": 0},
                }
            }
        )


def test_diagnostic_line_requires_path() -> None:
    with pytest.raises(ValidationError):
        spool.Diagnostic(severity="error", message="x", line=3)
    spool.Diagnostic(severity="error", message="x")
    spool.Diagnostic(severity="error", message="x", path="a.tex", line=0)


def test_result_wire_format_is_camel_case() -> None:
    result = spool.JobResult(
        job_id="j",
        kind=spool.JobKind.BUILD,
        terminal_status=spool.TerminalStatus.FAILED,
        error_code=spool.ErrorCode.TIMEOUT,
        finished_at="2026-01-01T00:00:00Z",
        log_bytes=5,
        log_truncated=True,
    )
    doc = json.loads(result.model_dump_json(by_alias=True, exclude_none=True))
    assert doc["terminalStatus"] == "failed" and doc["errorCode"] == "TIMEOUT"
    assert doc["logBytes"] == 5 and doc["logTruncated"] is True and doc["schemaVersion"] == 1


def test_json_schema_export(tmp_path: Path) -> None:
    schemas = spool.json_schemas()
    assert set(schemas) == {"ready", "cancel", "heartbeat", "result"}
    assert "schemaVersion" in schemas["ready"]["properties"]
    paths = spool.write_json_schemas(tmp_path)
    assert {p.name for p in paths} == {f"spool.{n}.schema.json" for n in schemas}
    assert json.loads(paths[0].read_text())["type"] == "object"


def test_marker_names_and_job_id_rule() -> None:
    assert spool.READY_MARKER == "ready.json" and spool.CANCEL_MARKER == "cancel.json"
    assert spool.RESULT_FILE == "result.json" and spool.COMPLETE_MARKER == "complete"
    assert spool.HEARTBEAT_RELATIVE_PATH == "_worker/heartbeat.json"
    assert spool.is_valid_job_id("0b0f6e2c-1111-4222-8333-444455556666")
    assert not spool.is_valid_job_id("../x") and not spool.is_valid_job_id("")
    assert not spool.is_valid_job_id("_worker")
