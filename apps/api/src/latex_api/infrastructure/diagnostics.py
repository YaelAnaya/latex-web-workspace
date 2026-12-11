"""Doctor probes: database, directories, workspace mount, bootstrap secret, worker heartbeat."""

from __future__ import annotations

import json
import os
import stat
import tempfile
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import Engine, text

from .db import migrate
from .security.bootstrap import FileBootstrapSecret

HEARTBEAT_STALE_SECONDS = 15
MAX_HEARTBEAT_BYTES = 64 * 1024

Check = tuple[str, str, str]  # (name, status, detail)


class DoctorProbe:
    def __init__(
        self,
        *,
        engine: Engine,
        state_dir: Path,
        artifacts_dir: Path,
        requests_dir: Path,
        results_dir: Path,
        workspace_dir: Path,
        bootstrap: FileBootstrapSecret,
        texlab_path: Path | None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._engine = engine
        self._dirs = {
            "state_dir": state_dir,
            "artifacts_dir": artifacts_dir,
            "requests_dir": requests_dir,
        }
        self._results = results_dir
        self._workspace = workspace_dir
        self._bootstrap = bootstrap
        self._texlab = texlab_path
        self._now = now
        # Set by the composition root: TexLab version (``--version``) and supervisor state.
        self.texlab_probe: Callable[[], Check] | None = None
        # Set by the composition root: ``git version`` through the hardened runner (M8).
        self.git_probe: Callable[[], Check] | None = None

    def database_ready(self) -> bool:
        try:
            with self._engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            return True
        except Exception:
            return False

    def run(self) -> list[Check]:
        checks: list[Check] = [self._database()]
        checks += [self._writable(name, path) for name, path in self._dirs.items()]
        checks.append(self._readable("results_dir", self._results))
        checks.append(self._workspace_check())
        checks.append(self._bootstrap_check())
        heartbeat = self._read_heartbeat()
        checks.append(self._worker_check(heartbeat))
        checks.append(self._toolchain_check(heartbeat))
        checks.append(self._texlab_check())
        if self.git_probe is not None:
            checks.append(self.git_probe())
        return checks

    def _database(self) -> Check:
        try:
            with self._engine.connect() as conn:
                mode = conn.exec_driver_sql("PRAGMA journal_mode").scalar()
                fks = conn.exec_driver_sql("PRAGMA foreign_keys").scalar()
            current = migrate.current_revision(self._engine)
            head = migrate.head_revision()
        except Exception as exc:
            return ("database", "error", f"database unavailable ({type(exc).__name__})")
        if current != head:
            return ("database", "error", f"schema revision {current} != head {head}")
        if str(mode).lower() != "wal" or fks != 1:
            return ("database", "warn", f"journal_mode={mode} foreign_keys={fks}")
        return ("database", "ok", f"journal_mode=wal, revision {current}")

    @staticmethod
    def _writable(name: str, path: Path) -> Check:
        if not path.is_dir():
            return (name, "error", "directory missing")
        try:
            with tempfile.NamedTemporaryFile(dir=path, prefix=".doctor-"):
                pass
        except OSError:
            return (name, "error", "directory not writable")
        return (name, "ok", "writable")

    @staticmethod
    def _readable(name: str, path: Path) -> Check:
        if not path.is_dir():
            return (name, "warn", "directory missing (worker not started yet?)")
        if not os.access(path, os.R_OK | os.X_OK):
            return (name, "error", "directory not readable")
        return (name, "ok", "readable")

    def _workspace_check(self) -> Check:
        p = self._workspace
        try:
            st = os.lstat(p)
        except FileNotFoundError:
            return ("workspace", "error", "workspace mount missing")
        except OSError:
            return ("workspace", "error", "workspace mount not accessible")
        if not stat.S_ISDIR(os.stat(p).st_mode):
            return ("workspace", "error", "workspace is not a directory")
        if not os.access(p, os.R_OK | os.W_OK | os.X_OK):
            return ("workspace", "error", "workspace not readable/writable")
        if stat.S_ISLNK(st.st_mode):
            return ("workspace", "ok", "present (configured path is a symlink)")
        return ("workspace", "ok", "present and writable")

    def _bootstrap_check(self) -> Check:
        if self._bootstrap.read() is None:
            return ("bootstrap_secret", "warn", "missing or invalid; bootstrap disabled")
        if self._bootstrap.permissions_too_open():
            return ("bootstrap_secret", "warn", "file is readable by group/others")
        return ("bootstrap_secret", "ok", "present")

    def _read_heartbeat(self) -> dict[str, Any] | None:
        path = self._results / "_worker" / "heartbeat.json"
        try:
            with open(path, "rb") as fh:
                raw = fh.read(MAX_HEARTBEAT_BYTES + 1)
            if len(raw) > MAX_HEARTBEAT_BYTES:
                return None
            data = json.loads(raw)
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) else None

    def _worker_check(self, hb: dict[str, Any] | None) -> Check:
        if hb is None:
            return ("worker", "unknown", "no worker heartbeat yet")
        try:
            updated = datetime.fromisoformat(str(hb["updatedAt"]))
            age = (self._now() - updated).total_seconds()
        except (KeyError, ValueError, TypeError):
            return ("worker", "warn", "heartbeat malformed")
        state = str(hb.get("state", "unknown"))[:32]
        version = str(hb.get("workerVersion", "unknown"))[:64]
        if age > HEARTBEAT_STALE_SECONDS:
            return (
                "worker",
                "warn",
                f"heartbeat stale ({int(age)} s old); new builds are not dispatched",
            )
        if state == "stopping":
            return ("worker", "warn", f"worker {version} is stopping")
        return ("worker", "ok", f"state={state}, version {version}, heartbeat {age:.0f} s ago")

    @staticmethod
    def _toolchain_check(hb: dict[str, Any] | None) -> Check:
        tc = hb.get("toolchain") if hb else None
        if not isinstance(tc, dict) or not tc:
            return ("toolchain", "unknown", "reported by worker heartbeat (not available yet)")
        parts = [f"{str(k)[:32]}={str(v)[:64] if v else 'missing'}" for k, v in sorted(tc.items())]
        status = "ok" if all(tc.values()) else "warn"
        return ("toolchain", status, ", ".join(parts)[:500])

    def _texlab_check(self) -> Check:
        if self.texlab_probe is not None:
            return self.texlab_probe()
        if self._texlab is None:
            return ("texlab", "unknown", "not configured (milestone M3)")
        if os.access(self._texlab, os.X_OK):
            return ("texlab", "ok", "executable present")
        return ("texlab", "warn", "configured path is not executable")
