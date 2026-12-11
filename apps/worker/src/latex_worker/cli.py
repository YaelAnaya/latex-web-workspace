"""``latexws-worker`` console entry point."""

from __future__ import annotations

import argparse
import asyncio
import logging
import sys

from . import __version__
from .config import WorkerConfig
from .service import AlreadyRunning, Worker, dump_toolchain, install_signal_handlers
from .toolchain import detect_toolchain


async def _run(config: WorkerConfig, *, once: bool) -> int:
    worker = Worker(config)
    try:
        await worker.startup()
    except AlreadyRunning as exc:
        print(f"latexws-worker: {exc}", file=sys.stderr)
        return 75
    install_signal_handlers(worker)
    logging.getLogger("latex_worker").info(
        "worker %s ready; requests=%s results=%s jobs=%s",
        __version__,
        config.requests_dir,
        config.results_dir,
        config.jobs_dir,
    )
    await worker.serve(once=once)
    return 0


async def _doctor(config: WorkerConfig) -> int:
    worker = Worker(config)
    worker.prepare_directories()
    toolchain = await detect_toolchain(config, config.jobs_dir / "_probe")
    print(dump_toolchain(toolchain))
    return 0 if toolchain.get("latexmk") else 1


def _health(config: WorkerConfig, max_age: float) -> int:
    """Exit 0 when the heartbeat file is fresh (container HEALTHCHECK)."""
    from datetime import UTC, datetime

    from latexws_contracts import spool

    path = config.results_dir / spool.HEARTBEAT_RELATIVE_PATH
    try:
        beat = spool.WorkerHeartbeat.model_validate_json(path.read_bytes())
        updated = datetime.fromisoformat(beat.updated_at.replace("Z", "+00:00"))
    except (OSError, ValueError):
        print("no valid heartbeat", file=sys.stderr)
        return 1
    age = (datetime.now(UTC) - updated).total_seconds()
    if age > max_age:
        print(f"heartbeat is {age:.0f}s old", file=sys.stderr)
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="latexws-worker", description=__doc__)
    parser.add_argument("--version", action="version", version=f"latexws-worker {__version__}")
    sub = parser.add_subparsers(dest="command")
    run = sub.add_parser("run", help="process requests until stopped (default)")
    run.add_argument("--once", action="store_true", help="exit when the queue is empty")
    sub.add_parser("doctor", help="print detected toolchain versions and exit")
    health = sub.add_parser("health", help="exit 0 if the worker heartbeat is fresh")
    health.add_argument("--max-age", type=float, default=15.0, help="seconds (default 15)")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        stream=sys.stderr,
    )
    config = WorkerConfig.from_env()
    if args.command == "health":
        return _health(config, args.max_age)
    if args.command == "doctor":
        return asyncio.run(_doctor(config))
    return asyncio.run(_run(config, once=bool(getattr(args, "once", False))))


if __name__ == "__main__":
    raise SystemExit(main())
