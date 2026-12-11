from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from pathlib import Path

import pytest
from latex_worker.config import WorkerConfig
from latex_worker.service import Worker
from worker_support import TEX_BIN, Spool


@pytest.fixture(scope="session")
def shared_texmf_var(tmp_path_factory: pytest.TempPathFactory) -> Path:
    # lualatex rebuilds its font database into TEXMFVAR; share it across tests.
    return tmp_path_factory.mktemp("texmf-var")


@pytest.fixture
def make_config(tmp_path: Path, shared_texmf_var: Path) -> Callable[..., WorkerConfig]:
    def factory(**overrides: object) -> WorkerConfig:
        base = {
            "requests_dir": tmp_path / "spool" / "requests",
            "results_dir": tmp_path / "spool" / "results",
            "jobs_dir": tmp_path / "jobs",
            "tex_bin_dir": TEX_BIN if TEX_BIN.exists() else None,
            "poll_interval": 0.05,
            "heartbeat_interval": 0.2,
            "kill_grace": 0.5,
            "texmf_var_dir": shared_texmf_var,
        }
        base.update(overrides)
        return WorkerConfig(**base)  # type: ignore[arg-type]

    return factory


@pytest.fixture
def spool_dirs(tmp_path: Path, make_config: Callable[..., WorkerConfig]) -> Spool:
    config = make_config()
    config.requests_dir.mkdir(parents=True)
    return Spool(root=tmp_path, config=config)


@pytest.fixture
async def worker(spool_dirs: Spool) -> AsyncIterator[Worker]:
    w = Worker(spool_dirs.config)
    await w.startup()
    try:
        yield w
    finally:
        w.release_lock()
