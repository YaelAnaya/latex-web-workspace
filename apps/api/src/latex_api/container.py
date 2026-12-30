"""Composition root: wires settings to adapters and use cases."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import timedelta

from sqlalchemy import Engine

from .application.activity_service import ActivityService
from .application.annotation_service import AnnotationService
from .application.bibliography_service import BibliographyService
from .application.builds_scheduler import BuildScheduler, SchedulerPolicy
from .application.builds_service import ArtifactPins, BuildService
from .application.clock import SystemClock
from .application.documents_service import DocumentService
from .application.files_service import FilesService
from .application.finding_service import FindingService
from .application.git_service import GitService
from .application.guard import Guard
from .application.health_service import HealthService
from .application.library_file_service import LibraryFileService
from .application.library_service import LibraryService
from .application.lsp_service import LspService
from .application.organisation_service import OrganisationService
from .application.project_locks import ProjectLocks
from .application.projects_service import ProjectService
from .application.proposals_service import ProposalService
from .application.recovery_service import RecoveryService
from .application.reference_file_service import ReferenceFileService
from .application.reference_proposals_service import ReferenceProposalService
from .application.research_service import ResearchService
from .application.research_session_service import ResearchSessionService
from .application.spaces_service import SpaceService
from .config import Settings
from .infrastructure.artifacts import LocalArtifactStore
from .infrastructure.bibliography.parser import parse_bibtex
from .infrastructure.bibliography.serializer import serialize_entries
from .infrastructure.db import migrate
from .infrastructure.db.engine import create_sqlite_engine
from .infrastructure.db.git_settings import SqlGitIdentityStore
from .infrastructure.db.repositories import SqlUnitOfWorkFactory
from .infrastructure.diagnostics import DoctorProbe
from .infrastructure.events.bus import EventBus
from .infrastructure.fs.project_files import LocalProjectFiles
from .infrastructure.fs.projects_root import LocalProjectsRootFilesystem
from .infrastructure.fs.watcher import WatcherSupervisor
from .infrastructure.git.cli import GitCli
from .infrastructure.lsp.paths import LspProjectPaths
from .infrastructure.lsp.supervisor import TexLabSupervisor
from .infrastructure.reference_files import LocalReferenceFileStore
from .infrastructure.research_config import FileResearchConfigStore
from .infrastructure.security.rate_limit import ConnectionLimiter
from .infrastructure.spool import FileSpoolGateway
from .infrastructure.spool_results import ResultLimits
from .infrastructure.spool_snapshot import ProjectScanner, SnapshotLimits

log = logging.getLogger(__name__)


@dataclass
class Container:
    settings: Settings
    engine: Engine
    bus: EventBus
    projects: ProjectService
    health: HealthService
    ws_connections: ConnectionLimiter = field(init=False)
    builds: BuildService = field(init=False)
    build_scheduler: BuildScheduler = field(init=False)
    lsp: LspService = field(init=False)
    project_locks: ProjectLocks = field(init=False)
    watcher: WatcherSupervisor = field(init=False)
    files: FilesService = field(init=False)
    documents: DocumentService = field(init=False)
    recovery: RecoveryService = field(init=False)
    bibliography: BibliographyService = field(init=False)
    proposals: ProposalService = field(init=False)
    activity: ActivityService = field(init=False)
    git: GitService = field(init=False)
    spaces: SpaceService = field(init=False)
    library: LibraryService = field(init=False)
    organisation: OrganisationService = field(init=False)
    annotations: AnnotationService = field(init=False)
    findings: FindingService = field(init=False)
    library_file: LibraryFileService = field(init=False)
    reference_files: ReferenceFileService = field(init=False)
    reference_proposals: ReferenceProposalService = field(init=False)
    research_sessions: ResearchSessionService = field(init=False)
    research: ResearchService = field(init=False)


def build_container(settings: Settings) -> Container:
    """Pure wiring; touches no files (the engine connects lazily)."""
    engine = create_sqlite_engine(settings.database_path)
    uow = SqlUnitOfWorkFactory(engine)
    clock = SystemClock()
    guard = Guard(uow, clock)
    bus = EventBus()
    probe = DoctorProbe(
        engine=engine,
        state_dir=settings.state_dir,
        artifacts_dir=settings.artifacts_dir,
        requests_dir=settings.requests_dir,
        results_dir=settings.results_dir,
        projects_root=settings.projects_root,
        texlab_path=settings.texlab_path,
    )
    projects = ProjectService(
        uow_factory=uow,
        clock=clock,
        guard=guard,
        fs=LocalProjectsRootFilesystem(settings.projects_root),
        events=bus,
    )
    health = HealthService(ready_probe=probe.database_ready, doctor_probe=probe.run)
    container = Container(settings, engine, bus, projects, health)
    container.spaces = SpaceService(uow_factory=uow, clock=clock, guard=guard, events=bus)
    container.ws_connections = ConnectionLimiter(
        {"events": settings.ws_max_event_connections, "lsp": settings.ws_max_lsp_connections}
    )
    _wire_files(container, uow, clock, guard)
    _wire_proposals(container, uow, clock, guard)
    _wire_builds(container, uow, clock, guard)
    _wire_lsp(container, uow, guard, probe)
    _wire_git(container, uow, clock, guard, probe)
    return container


def _wire_files(
    container: Container, uow: SqlUnitOfWorkFactory, clock: SystemClock, guard: Guard
) -> None:
    """Files, documents, watcher, lease/drafts/session (M2-02/04/05)."""
    s = container.settings
    locks = ProjectLocks()
    fs = LocalProjectFiles(s.projects_root)
    watcher = WatcherSupervisor(
        fs=fs,
        bus=container.bus,
        subscriber_count=container.bus.subscriber_count,
        locks=locks,
        uow_factory=uow,
        clock=clock,
        enabled=s.watcher_enabled,
        force_polling=s.watcher_force_polling,
        idle_seconds=s.watcher_idle_seconds,
        tick_seconds=s.watcher_tick_seconds,
    )
    common = {"uow_factory": uow, "clock": clock, "guard": guard, "fs": fs}
    container.project_locks = locks
    container.watcher = watcher
    container.files = FilesService(
        **common,
        events=container.bus,
        locks=locks,
        tracker=watcher,
        max_asset_bytes=s.max_asset_bytes,
    )
    container.documents = DocumentService(
        **common,
        events=container.bus,
        locks=locks,
        tracker=watcher,
        max_source_bytes=s.max_source_bytes,
    )
    container.recovery = RecoveryService(**common, events=container.bus, tracker=watcher)
    container.bibliography = BibliographyService(
        uow_factory=uow,
        guard=guard,
        fs=fs,
        parse=parse_bibtex,
        max_source_bytes=s.max_source_bytes,
    )
    container.library_file = LibraryFileService(
        uow_factory=uow,
        clock=clock,
        guard=guard,
        fs=fs,
        events=container.bus,
        locks=locks,
        tracker=watcher,
        parse=parse_bibtex,
        serialize=serialize_entries,
        max_source_bytes=s.max_source_bytes,
    )
    pdfs = LocalReferenceFileStore(s.reference_files_path, max_bytes=s.max_asset_bytes)
    container.library = LibraryService(
        uow_factory=uow,
        clock=clock,
        guard=guard,
        events=container.bus,
        files=container.library_file,
        pdfs=pdfs,
        parse=parse_bibtex,
        serialize=serialize_entries,
    )
    container.organisation = OrganisationService(uow_factory=uow, clock=clock, guard=guard)
    container.annotations = AnnotationService(uow_factory=uow, clock=clock, guard=guard)
    container.findings = FindingService(uow_factory=uow, clock=clock, guard=guard)
    container.reference_files = ReferenceFileService(
        uow_factory=uow,
        clock=clock,
        guard=guard,
        store=pdfs,
        ttl=timedelta(days=s.reference_file_ttl_days),
    )
    container.reference_proposals = ReferenceProposalService(
        uow_factory=uow, clock=clock, guard=guard, library=container.library
    )
    container.research_sessions = ResearchSessionService(uow_factory=uow, clock=clock, guard=guard)
    container.research = ResearchService(
        uow_factory=uow, guard=guard, store=FileResearchConfigStore(s.state_dir / "research.json")
    )


def _wire_proposals(
    container: Container, uow: SqlUnitOfWorkFactory, clock: SystemClock, guard: Guard
) -> None:
    """Patch proposals + activity feed (M10-02/03). Needs the locks/watcher from files."""
    container.proposals = ProposalService(
        uow_factory=uow,
        clock=clock,
        guard=guard,
        fs=LocalProjectFiles(container.settings.projects_root),
        events=container.bus,
        locks=container.project_locks,
        tracker=container.watcher,
        max_source_bytes=container.settings.max_source_bytes,
        ttl=timedelta(seconds=container.settings.proposal_ttl_seconds),
    )
    container.activity = ActivityService(uow_factory=uow, guard=guard)


def _wire_git(
    container: Container,
    uow: SqlUnitOfWorkFactory,
    clock: SystemClock,
    guard: Guard,
    probe: DoctorProbe,
) -> None:
    """Local Git (M8): hardened git CLI adapter + use cases; hint events on saves."""
    s = container.settings
    container.git = GitService(
        uow_factory=uow,
        clock=clock,
        guard=guard,
        git=GitCli(
            projects_root=s.projects_root,
            executable=s.resolved_git_path(),
            runtime_dir=s.state_dir / "git-runtime",
        ),
        identities=SqlGitIdentityStore(container.engine),
        events=container.bus,
        locks=container.project_locks,
    )
    container.bus.add_listener(container.git.on_event)
    probe.git_probe = container.git.doctor_check


def _wire_lsp(
    container: Container, uow: SqlUnitOfWorkFactory, guard: Guard, probe: DoctorProbe
) -> None:
    """TexLab supervisor + LSP use cases (M3). Processes start lazily on the event loop."""
    s = container.settings
    supervisor = TexLabSupervisor(executable=s.texlab_path, runtime_dir=s.state_dir / "lsp-runtime")
    container.lsp = LspService(
        uow_factory=uow,
        guard=guard,
        server=supervisor,
        paths=LspProjectPaths(s.projects_root),
        events=container.bus,
    )
    probe.texlab_probe = supervisor.doctor_check


def _wire_builds(
    container: Container, uow: SqlUnitOfWorkFactory, clock: SystemClock, guard: Guard
) -> None:
    """Build scheduler, spool gateway and artifact cache (M4/M5)."""
    s = container.settings
    store = LocalArtifactStore(s.artifacts_dir)
    scanner = ProjectScanner(s.projects_root, max_entries=s.snapshot_max_entries)
    spool = FileSpoolGateway(
        requests_dir=s.requests_dir,
        results_dir=s.results_dir,
        store=store,
        scanner=scanner,
        stale_after_seconds=s.worker_stale_seconds,
        snapshot_limits=SnapshotLimits(
            max_bytes=s.snapshot_max_bytes, max_entries=s.snapshot_max_entries
        ),
        result_limits=ResultLimits(max_log_bytes=s.build_log_max_bytes),
    )
    pins = ArtifactPins()
    container.builds = BuildService(
        uow_factory=uow,
        clock=clock,
        guard=guard,
        spool=spool,
        store=store,
        scanner=scanner,
        events=container.bus,
        pins=pins,
        sync_timeout_seconds=s.sync_timeout_seconds,
    )
    container.build_scheduler = BuildScheduler(
        uow_factory=uow,
        clock=clock,
        spool=spool,
        store=store,
        events=container.bus,
        service=container.builds,
        pins=pins,
        locks=container.project_locks,
        policy=SchedulerPolicy(
            poll_interval=s.build_poll_interval, quota_bytes=s.artifact_quota_bytes
        ),
    )
    container.bus.add_listener(container.build_scheduler.on_event)


def prepare_runtime(container: Container) -> None:
    """Startup side effects: data directories, migrations (single process)."""
    s = container.settings
    for directory in (s.state_dir, s.artifacts_dir, s.requests_dir):
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if s.dev_mode:
        s.results_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        s.projects_root.mkdir(parents=True, exist_ok=True)
    elif not s.projects_root.is_dir():
        # Never create the projects root implicitly outside dev mode.
        log.warning("projects root is missing; project endpoints will return 503")
    migrate.upgrade(container.engine)
