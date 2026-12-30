"""Synchronous HTTP client for the LaTeX Web Workspace REST API (``/api/v1``).

Design notes
------------
* One method per operation; request and response bodies are the Pydantic models of
  :mod:`latexws_contracts` (never redefined here).
* Failures raise :class:`~latexws_client.errors.ApiError` (problem+json is parsed into
  ``code``/``status``/``detail``/``request_id``/``retryable``/``extensions``).
* Retries are bounded and jittered and only happen for requests that are safe to repeat:
  ``GET``/``HEAD`` and ``POST`` carrying an ``Idempotency-Key``. A 412 is never retried or
  auto-applied.
* Before the first mutating request the client calls ``GET /health`` once and refuses to talk
  to a server whose API version family it does not support.
* There is no authentication (ADR-0006): the API accepts local requests without an
  ``Origin``. The client declares itself with ``X-Latexws-Client`` (``cli`` by default, ``mcp``
  for the MCP adapter), an optional ``X-Latexws-Client-Label`` and an optional per-process
  ``X-Latexws-Client-Id``. That identity is self-declared: audit/UX only, never a credential.
* Every mutating request is sent as ``Content-Type: application/json`` (multipart only for
  the file-creation route), as the API's same-origin policy requires.
"""

from __future__ import annotations

import contextlib
import hashlib
import os
import random
import time
import unicodedata
import uuid
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any, TypeVar
from urllib.parse import quote

import httpx
from latexws_contracts import api as api_dto
from latexws_contracts import bibliography as bib_dto
from latexws_contracts import builds as builds_dto
from latexws_contracts import files as files_dto
from latexws_contracts import git as git_dto
from latexws_contracts import library as library_dto
from latexws_contracts import proposals as proposals_dto
from latexws_contracts import reading as reading_dto
from latexws_contracts import reference_proposals as refprop_dto
from latexws_contracts import research as research_dto
from latexws_contracts import research_sessions as sessions_dto
from latexws_contracts.errors import PROBLEM_CONTENT_TYPE
from pydantic import BaseModel, TypeAdapter

from .errors import (
    ApiError,
    ApiVersionMismatch,
    ClientError,
    ConnectionFailed,
    ProjectAmbiguous,
    ProjectNotFound,
    RequestTimeout,
)

DEFAULT_BASE_URL = "http://127.0.0.1:8080"
API_PREFIX = "/api/v1"
#: API version family this client was written for. ``0.x`` families are compared on minor.
SUPPORTED_API_VERSION = "0.2"
USER_AGENT = "latexws-client/0.2.0"
CLIENT_KINDS = frozenset({"web", "cli", "mcp"})

RETRY_STATUSES = frozenset({429, 502, 503, 504})
_MUTATING = frozenset({"POST", "PUT", "PATCH", "DELETE"})

M = TypeVar("M", bound=BaseModel)
_SYNC_RESULT = TypeAdapter(builds_dto.SyncResult)


class WaitTimeout(ClientError):
    """A polling helper ran out of time (the remote job is left untouched)."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


class DestinationExists(ClientError):
    """A download target already exists and ``overwrite`` was not requested."""

    def __init__(self, path: Path) -> None:
        super().__init__(f"{path} already exists")
        self.path = path


class IntegrityError(ClientError):
    """Downloaded bytes do not match the expected SHA-256 or length."""


@dataclass(frozen=True)
class Download:
    path: Path
    bytes: int
    sha256: str


def _major_minor(version: str) -> tuple[int, int]:
    parts = version.split("-")[0].split("+")[0].split(".")
    try:
        return int(parts[0]), int(parts[1]) if len(parts) > 1 else 0
    except (ValueError, IndexError):
        raise ValueError(version) from None


def versions_compatible(server: str, supported: str = SUPPORTED_API_VERSION) -> bool:
    """Same major; for ``0.x`` the minor must match too (pre-1.0 minors may break)."""
    try:
        s_major, s_minor = _major_minor(server)
        c_major, c_minor = _major_minor(supported)
    except ValueError:
        return False
    if s_major != c_major:
        return False
    return s_minor == c_minor if s_major == 0 else s_minor >= c_minor


def normalize_base_url(base_url: str) -> str:
    """Accept ``http://host:port`` or the full ``…/api/v1`` URL; return the API root."""
    url = base_url.strip().rstrip("/")
    if not url.endswith(API_PREFIX):
        url += API_PREFIX
    return url


def _seg(value: object) -> str:
    """One URL path segment (ids only; user paths always travel in query/body)."""
    return quote(str(value), safe="")


def _fold(text: str) -> str:
    return unicodedata.normalize("NFC", text).casefold()


def _etag(value: str) -> str:
    return '"' + value.strip().removeprefix("W/").strip('"') + '"'


class LatexwsClient:
    def __init__(
        self,
        base_url: str = DEFAULT_BASE_URL,
        *,
        client_kind: str = "cli",
        client_label: str | None = None,
        client_id: str | None = None,
        timeout: float = 30.0,
        connect_timeout: float = 5.0,
        max_retries: int = 2,
        backoff_base: float = 0.25,
        backoff_cap: float = 4.0,
        check_version: bool = True,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] | None = None,
        random_func: Callable[[], float] = random.random,
        request_id_factory: Callable[[], str] | None = None,
    ) -> None:
        self.api_url = normalize_base_url(base_url)
        if client_kind not in CLIENT_KINDS:
            raise ValueError(f"client_kind must be one of {sorted(CLIENT_KINDS)}")
        self.client_kind = client_kind
        self.client_label = client_label
        self.client_id = client_id
        identity = {"X-Latexws-Client": client_kind}
        if client_label:
            identity["X-Latexws-Client-Label"] = client_label
        if client_id:
            identity["X-Latexws-Client-Id"] = client_id
        self.max_retries = max(0, max_retries)
        self.backoff_base = backoff_base
        self.backoff_cap = backoff_cap
        self.check_version = check_version
        self._sleep = sleep or time.sleep
        self._random = random_func
        self._request_id_factory = request_id_factory or (lambda: f"lws-{uuid.uuid4().hex[:16]}")
        self.last_request_id: str | None = None
        self._version_checked = False
        self.server_version: str | None = None
        self._http = httpx.Client(
            base_url=self.api_url,
            timeout=httpx.Timeout(timeout, connect=min(connect_timeout, timeout)),
            transport=transport,
            follow_redirects=False,
            trust_env=False,  # the API is local: never route it through an env proxy
            headers={"User-Agent": USER_AGENT, "Accept": "application/json", **identity},
        )

    # -- lifecycle -------------------------------------------------------------------

    def __enter__(self) -> LatexwsClient:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:
        self._http.close()

    def __repr__(self) -> str:
        return f"LatexwsClient(api_url={self.api_url!r}, client={self.client_kind!r})"

    # -- transport -------------------------------------------------------------------

    def _delay(self, attempt: int, retry_after: str | None) -> float:
        if retry_after:
            with contextlib.suppress(ValueError):
                return min(max(float(retry_after), 0.0), 10.0)
        ceiling = min(self.backoff_cap, self.backoff_base * (2**attempt))
        return ceiling * (0.5 + self._random() / 2)  # "equal jitter": never 0, never > ceiling

    def _problem_error(self, resp: httpx.Response) -> ApiError:
        header_rid = resp.headers.get("x-request-id")
        body: Any = None
        with contextlib.suppress(ValueError):
            body = resp.json()
        if isinstance(body, dict) and (
            "code" in body or PROBLEM_CONTENT_TYPE in resp.headers.get("content-type", "")
        ):
            return ApiError.from_problem(resp.status_code, body, header_request_id=header_rid)
        default = "SERVICE_UNAVAILABLE" if resp.status_code == 503 else f"HTTP_{resp.status_code}"
        detail = f"HTTP {resp.status_code} {resp.reason_phrase}".strip()
        return ApiError(
            default,
            resp.status_code,
            detail,
            request_id=header_rid,
            retryable=resp.status_code in RETRY_STATUSES,
        )

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, Any] | None = None,
        json: Any = None,
        data: Mapping[str, Any] | None = None,
        files: Any = None,
        headers: Mapping[str, str] | None = None,
        idempotency_key: str | None = None,
        stream: bool = False,
        ok: tuple[int, ...] = (),
    ) -> httpx.Response:
        method = method.upper()
        if method in _MUTATING and self.check_version and not self._version_checked:
            self.check_api_version()
        send_headers = {"X-Request-Id": self._request_id_factory(), **(headers or {})}
        self.last_request_id = send_headers["X-Request-Id"]
        if method in _MUTATING and files is None:
            # Required by the API for every state change, body or not (ADR-0006).
            send_headers.setdefault("Content-Type", "application/json")
        if idempotency_key:
            send_headers["Idempotency-Key"] = idempotency_key
        safe_to_retry = method in ("GET", "HEAD") or (method == "POST" and bool(idempotency_key))
        attempts = 1 + (self.max_retries if safe_to_retry else 0)
        clean_params = {k: v for k, v in (params or {}).items() if v is not None}
        for attempt in range(attempts):
            last = attempt == attempts - 1
            try:
                request = self._http.build_request(
                    method,
                    path,
                    params=clean_params or None,
                    json=json,
                    data=data,
                    files=files,
                    headers=send_headers,
                )
                resp = self._http.send(request, stream=stream)
            except httpx.TimeoutException as exc:
                is_connect = isinstance(exc, httpx.ConnectTimeout | httpx.PoolTimeout)
                error: ApiError = (
                    ConnectionFailed(
                        f"connection to {self.api_url} timed out",
                        request_id=send_headers["X-Request-Id"],
                    )
                    if is_connect
                    else RequestTimeout(
                        f"{method} {path} timed out", request_id=send_headers["X-Request-Id"]
                    )
                )
                if last:
                    raise error from None
                self._sleep(self._delay(attempt, None))
                continue
            except httpx.TransportError as exc:
                error = ConnectionFailed(
                    f"cannot reach {self.api_url}: {type(exc).__name__}",
                    request_id=send_headers["X-Request-Id"],
                )
                if last:
                    raise error from None
                self._sleep(self._delay(attempt, None))
                continue
            if resp.status_code < 400 or resp.status_code in ok:
                return resp
            if stream:
                resp.read()
            error = self._problem_error(resp)
            resp.close()
            if not last and resp.status_code in RETRY_STATUSES:
                self._sleep(self._delay(attempt, resp.headers.get("retry-after")))
                continue
            raise error
        raise AssertionError("unreachable")  # pragma: no cover

    @staticmethod
    def _model(cls: type[M], resp: httpx.Response) -> M:
        return cls.model_validate(resp.json())

    def check_api_version(self) -> api_dto.HealthResponse:
        """``GET /health`` and verify the server's API version family. Cached per client."""
        health = self.health()
        self.server_version = health.version
        if not versions_compatible(health.version):
            raise ApiVersionMismatch(health.version, SUPPORTED_API_VERSION)
        self._version_checked = True
        return health

    # -- health and doctor -------------------------------------------------------------

    def health(self) -> api_dto.HealthResponse:
        """Public readiness. A 503 with a health body is returned, not raised."""
        resp = self._request("GET", "/health", ok=(503,))
        try:
            return self._model(api_dto.HealthResponse, resp)
        except ValueError:
            raise self._problem_error(resp) from None

    def doctor(self) -> api_dto.DoctorResponse:
        return self._model(api_dto.DoctorResponse, self._request("GET", "/doctor"))

    # -- projects root and projects ----------------------------------------------------

    def list_projects_root_directories(
        self, parent: str = "", *, cursor: str | None = None, limit: int | None = None
    ) -> api_dto.ProjectsRootDirectoryList:
        resp = self._request(
            "GET",
            "/projects-root/directories",
            params={"parent": parent or None, "cursor": cursor, "limit": limit},
        )
        return self._model(api_dto.ProjectsRootDirectoryList, resp)

    def list_projects(
        self,
        *,
        cursor: str | None = None,
        limit: int | None = None,
        status: str | None = None,
        space: str | None = None,
    ) -> api_dto.ProjectList:
        """``status``: all|active|archived|trashed. ``space``: a space id, or ``"none"``
        for projects that are in no space."""
        resp = self._request(
            "GET",
            "/projects",
            params={"cursor": cursor, "limit": limit, "status": status, "space": space},
        )
        return self._model(api_dto.ProjectList, resp)

    def iter_projects(self, *, page_size: int = 200) -> Iterator[api_dto.Project]:
        cursor: str | None = None
        while True:
            page = self.list_projects(cursor=cursor, limit=page_size)
            yield from page.items
            cursor = page.next_cursor
            if not cursor:
                return

    def get_project(self, project_id: str) -> api_dto.Project:
        return self._model(api_dto.Project, self._request("GET", f"/projects/{_seg(project_id)}"))

    def create_project(
        self,
        root_relative_path: str,
        *,
        display_name: str | None = None,
        template: str | None = "minimal",
        space_id: str | None = None,
    ) -> api_dto.Project:
        """Create from a template in a new/empty directory (default) or, with
        ``template=None``, register an existing directory. ``space_id`` puts the project in
        that space atomically."""
        body = api_dto.ProjectCreateRequest.model_validate(
            {
                "rootRelativePath": root_relative_path,
                "displayName": display_name,
                "template": template,
                "spaceId": space_id,
            }
        )
        resp = self._request("POST", "/projects", json=body.model_dump(by_alias=True))
        return self._model(api_dto.Project, resp)

    def register_project(
        self, root_relative_path: str, *, display_name: str | None = None
    ) -> api_dto.Project:
        return self.create_project(root_relative_path, display_name=display_name, template=None)

    def update_project_settings(self, project_id: str, **changes: Any) -> api_dto.Project:
        """``root_tex``, ``engine``, ``auto_build``, ``auto_save``, ``debounce_ms`` and
        ``timeout_seconds``; only the given keys are sent (``root_tex=None`` clears it)."""
        body = api_dto.ProjectSettingsPatch.model_validate(changes)
        payload = body.model_dump(by_alias=True, include=set(changes))
        resp = self._request("PATCH", f"/projects/{_seg(project_id)}/settings", json=payload)
        return self._model(api_dto.Project, resp)

    def set_project_trust(self, project_id: str, trusted: bool) -> api_dto.Project:
        resp = self._request(
            "PUT", f"/projects/{_seg(project_id)}/trust", json={"trusted": bool(trusted)}
        )
        return self._model(api_dto.Project, resp)

    def set_projects_space(
        self, project_ids: list[str], space_id: str | None
    ) -> list[api_dto.Project]:
        """Move projects into a space (``None`` clears it); all or nothing."""
        body = api_dto.ProjectBatchSpaceRequest.model_validate(
            {"projectIds": project_ids, "spaceId": space_id}
        )
        resp = self._request("POST", "/projects/batch/space", json=body.model_dump(by_alias=True))
        return self._model(api_dto.ProjectBatchResult, resp).items

    def set_projects_lifecycle(
        self, project_ids: list[str], *, change: str, value: bool
    ) -> list[api_dto.Project]:
        """``change``: ``"archive"`` or ``"trash"``; all or nothing."""
        body = api_dto.ProjectBatchLifecycleRequest.model_validate(
            {"projectIds": project_ids, "change": change, "value": value}
        )
        resp = self._request(
            "POST", "/projects/batch/lifecycle", json=body.model_dump(by_alias=True)
        )
        return self._model(api_dto.ProjectBatchResult, resp).items

    def delete_project(self, project_id: str) -> None:
        """Unregister the project; its files are left on disk."""
        self._request("DELETE", f"/projects/{_seg(project_id)}")

    def resolve_project(self, ref: str) -> api_dto.Project:
        """UUID, or an unambiguous alias (root path), display name or directory name."""
        ref = ref.strip()
        try:
            return self.get_project(str(uuid.UUID(ref)))
        except ValueError:
            pass
        projects = list(self.iter_projects())
        wanted = _fold(ref)
        tiers: list[Callable[[api_dto.Project], bool]] = [
            lambda p: _fold(p.root_relative_path) == wanted,
            lambda p: _fold(p.display_name) == wanted,
            lambda p: _fold(p.root_relative_path.rsplit("/", 1)[-1]) == wanted,
        ]
        for matches_ref in tiers:
            found = [p for p in projects if matches_ref(p)]
            if len(found) == 1:
                return found[0]
            if len(found) > 1:
                raise ProjectAmbiguous(ref, [(p.id, p.root_relative_path) for p in found])
        raise ProjectNotFound(ref)

    # -- files and documents -----------------------------------------------------------

    def list_files(
        self,
        project_id: str,
        parent: str = "",
        *,
        cursor: str | None = None,
        limit: int | None = None,
        include_aux: bool = False,
    ) -> files_dto.FileList:
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/files",
            params={
                "parent": parent,
                "cursor": cursor,
                "limit": limit,
                "includeAux": True if include_aux else None,
            },
        )
        return self._model(files_dto.FileList, resp)

    def iter_files(
        self, project_id: str, parent: str = "", *, include_aux: bool = False
    ) -> Iterator[files_dto.FileEntry]:
        cursor: str | None = None
        while True:
            page = self.list_files(project_id, parent, cursor=cursor, include_aux=include_aux)
            yield from page.items
            cursor = page.next_cursor
            if not cursor:
                return

    def get_file_manifest(self, project_id: str, path: str = "") -> files_dto.FileManifest:
        resp = self._request(
            "GET", f"/projects/{_seg(project_id)}/files/manifest", params={"path": path}
        )
        return self._model(files_dto.FileManifest, resp)

    def create_directory(self, project_id: str, path: str) -> files_dto.FileEntry:
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/files",
            # multipart fields without a file part (the route only accepts form data)
            files={"path": (None, path), "kind": (None, "directory")},
        )
        return self._model(files_dto.FileEntry, resp)

    def upload_asset(
        self, project_id: str, path: str, source: Path | bytes | IO[bytes]
    ) -> files_dto.FileEntry:
        """Upload a binary asset (never overwrites). ``source`` is a file path, bytes or a
        binary file object."""
        url = f"/projects/{_seg(project_id)}/files"
        form = {"path": path, "kind": "asset"}
        name = path.rsplit("/", 1)[-1] or "asset"
        if isinstance(source, Path):
            with source.open("rb") as handle:
                resp = self._request(
                    "POST",
                    url,
                    data=form,
                    files={"file": (name, handle, "application/octet-stream")},
                )
        else:
            resp = self._request(
                "POST", url, data=form, files={"file": (name, source, "application/octet-stream")}
            )
        return self._model(files_dto.FileEntry, resp)

    def rename_file(
        self,
        project_id: str,
        source: str,
        to: str,
        *,
        base_hash: str | None = None,
        manifest_hash: str | None = None,
    ) -> files_dto.FileEntry:
        body = files_dto.FileRenameRequest.model_validate(
            {"from": source, "to": to, "baseHash": base_hash, "manifestHash": manifest_hash}
        )
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/files/rename",
            json=body.model_dump(by_alias=True),
        )
        return self._model(files_dto.FileEntry, resp)

    def delete_file(
        self,
        project_id: str,
        path: str,
        *,
        expected_hash: str | None = None,
        confirm: bool = False,
    ) -> None:
        self._request(
            "DELETE",
            f"/projects/{_seg(project_id)}/files",
            params={
                "path": path,
                "expectedHash": expected_hash,
                "confirm": "true" if confirm else None,
            },
        )

    def get_document(self, project_id: str, path: str) -> files_dto.DocumentSnapshot:
        resp = self._request("GET", f"/projects/{_seg(project_id)}/document", params={"path": path})
        return self._model(files_dto.DocumentSnapshot, resp)

    def put_document(
        self,
        project_id: str,
        path: str,
        text: str,
        *,
        if_match: str | None = None,
        create: bool = False,
        eol: str | None = None,
        bom: bool | None = None,
        generation: str | None = None,
        version: int | None = None,
    ) -> files_dto.DocumentWriteResult:
        """Compare-and-swap write: ``if_match=<diskHash>`` overwrites, ``create=True`` creates
        (``If-None-Match: *``). One of the two is mandatory; a stale hash raises a 412
        :class:`ApiError` carrying ``current_hash`` and is never retried."""
        if bool(if_match) == bool(create):
            raise ValueError("pass exactly one of if_match=<diskHash> or create=True")
        body = files_dto.DocumentWriteRequest.model_validate(
            {
                "path": path,
                "text": text,
                "eol": eol,
                "bom": bom,
                "generation": generation,
                "version": version,
            }
        )
        headers = {"If-None-Match": "*"} if create else {"If-Match": _etag(str(if_match))}
        resp = self._request(
            "PUT",
            f"/projects/{_seg(project_id)}/document",
            json=body.model_dump(by_alias=True, exclude_none=True),
            headers=headers,
        )
        return self._model(files_dto.DocumentWriteResult, resp)

    # -- builds ------------------------------------------------------------------------

    def start_build(
        self,
        project_id: str,
        *,
        root_tex: str | None = None,
        engine: str | None = None,
        saved_only: bool = False,
        idempotency_key: str | None = None,
    ) -> builds_dto.Build:
        """Queue a build. A fresh ``Idempotency-Key`` is generated when none is given, which
        makes the POST safe to retry on transport errors."""
        body = builds_dto.BuildCreateRequest.model_validate(
            {"rootTex": root_tex, "engine": engine, "savedOnly": saved_only}
        )
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/builds",
            json=body.model_dump(by_alias=True, exclude_none=True),
            idempotency_key=idempotency_key or f"cli-{uuid.uuid4().hex}",
        )
        return self._model(builds_dto.Build, resp)

    def list_builds(
        self, project_id: str, *, cursor: str | None = None, limit: int | None = None
    ) -> builds_dto.BuildList:
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/builds",
            params={"cursor": cursor, "limit": limit},
        )
        return self._model(builds_dto.BuildList, resp)

    def get_build(self, project_id: str, build_id: str) -> builds_dto.Build:
        resp = self._request("GET", f"/projects/{_seg(project_id)}/builds/{_seg(build_id)}")
        return self._model(builds_dto.Build, resp)

    def cancel_build(self, project_id: str, build_id: str) -> builds_dto.Build:
        resp = self._request("POST", f"/projects/{_seg(project_id)}/builds/{_seg(build_id)}/cancel")
        return self._model(builds_dto.Build, resp)

    def get_build_logs(
        self, project_id: str, build_id: str, *, offset: int = 0, limit: int | None = None
    ) -> builds_dto.LogChunk:
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/builds/{_seg(build_id)}/logs",
            params={"offset": offset, "limit": limit},
        )
        return self._model(builds_dto.LogChunk, resp)

    def wait_for_build(
        self,
        project_id: str,
        build_id: str,
        *,
        timeout: float | None = None,
        poll_interval: float = 0.4,
        max_interval: float = 2.0,
        on_update: Callable[[builds_dto.Build], None] | None = None,
    ) -> builds_dto.Build:
        """Poll until the build is terminal. ``timeout`` raises :class:`WaitTimeout` and leaves
        the job running."""
        deadline = None if timeout is None else time.monotonic() + timeout
        interval = poll_interval
        last_status: str | None = None
        while True:
            build = self.get_build(project_id, build_id)
            if on_update is not None and build.status != last_status:
                on_update(build)
            last_status = build.status
            if build.status in builds_dto.TERMINAL_BUILD_STATUSES:
                return build
            if deadline is not None and time.monotonic() >= deadline:
                raise WaitTimeout(
                    f"build {build_id} still {build.status} after {timeout:g}s (left running)"
                )
            self._sleep(
                interval
                if deadline is None
                else min(interval, max(0.0, deadline - time.monotonic()))
            )
            interval = min(max_interval, interval * 1.5)

    def follow_build_logs(
        self,
        project_id: str,
        build_id: str,
        *,
        offset: int = 0,
        limit: int = 64 * 1024,
        poll_interval: float = 0.4,
        timeout: float | None = None,
    ) -> Iterator[builds_dto.LogChunk]:
        """Yield non-empty log chunks until the log reaches EOF (build finished)."""
        deadline = None if timeout is None else time.monotonic() + timeout
        while True:
            chunk = self.get_build_logs(project_id, build_id, offset=offset, limit=limit)
            if chunk.text:
                yield chunk
            offset = chunk.next_offset
            if chunk.eof:
                return
            if deadline is not None and time.monotonic() >= deadline:
                raise WaitTimeout(f"log of build {build_id} not finished after {timeout:g}s")
            if not chunk.text:
                self._sleep(poll_interval)

    def list_diagnostics(
        self,
        project_id: str,
        *,
        source: str = "build",
        build_id: str | None = None,
        path: str | None = None,
    ) -> builds_dto.DiagnosticList:
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/diagnostics",
            params={"source": source, "buildId": build_id, "path": path},
        )
        return self._model(builds_dto.DiagnosticList, resp)

    # -- artifacts and SyncTeX ---------------------------------------------------------

    def get_latest_artifact(self, project_id: str) -> builds_dto.LatestArtifact:
        resp = self._request("GET", f"/projects/{_seg(project_id)}/artifacts/latest")
        return self._model(builds_dto.LatestArtifact, resp)

    def download_pdf(
        self,
        project_id: str,
        artifact_id: str,
        destination: Path,
        *,
        overwrite: bool = False,
        expected_sha256: str | None = None,
        on_progress: Callable[[int, int | None], None] | None = None,
    ) -> Download:
        """Stream the PDF to ``destination`` (a temp file next to it, renamed on success).

        Without ``overwrite`` an existing destination is never touched
        (:class:`DestinationExists`). The bytes are verified against the strong ETag (the
        PDF's SHA-256) and the content length.
        """
        destination = Path(destination)
        if not overwrite and os.path.lexists(destination):
            raise DestinationExists(destination)
        tmp = destination.with_name(f".{destination.name}.{uuid.uuid4().hex[:8]}.part")
        digest = hashlib.sha256()
        size = 0
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/artifacts/{_seg(artifact_id)}/pdf",
            params={"download": "true"},
            headers={"Accept": "application/pdf"},
            stream=True,
        )
        try:
            etag = resp.headers.get("etag")
            expected = expected_sha256 or (
                etag.strip().removeprefix("W/").strip('"') if etag else None
            )
            length_header = resp.headers.get("content-length")
            total = int(length_header) if length_header and length_header.isdigit() else None
            fd = os.open(
                tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o666
            )
            try:
                with os.fdopen(fd, "wb") as out:
                    for block in resp.iter_bytes(64 * 1024):
                        out.write(block)
                        digest.update(block)
                        size += len(block)
                        if on_progress is not None:
                            on_progress(size, total)
                    out.flush()
                    os.fsync(out.fileno())
            except httpx.TimeoutException:
                raise RequestTimeout("PDF download timed out") from None
            except httpx.TransportError as exc:
                raise ConnectionFailed(f"PDF download interrupted: {type(exc).__name__}") from None
            if total is not None and total != size:
                raise IntegrityError(f"incomplete download: {size} of {total} bytes")
            if expected and len(expected) == 64 and digest.hexdigest() != expected.lower():
                raise IntegrityError("downloaded PDF does not match its SHA-256")
            if overwrite:
                os.replace(tmp, destination)
            else:
                try:
                    os.link(tmp, destination)
                except FileExistsError:
                    raise DestinationExists(destination) from None
                except OSError:  # filesystem without hard links
                    if os.path.lexists(destination):
                        raise DestinationExists(destination) from None
                    os.rename(tmp, destination)
        finally:
            resp.close()
            with contextlib.suppress(FileNotFoundError):
                os.unlink(tmp)
        return Download(destination, size, digest.hexdigest())

    def sync_forward(
        self,
        project_id: str,
        artifact_id: str,
        *,
        path: str,
        line: int,
        character: int,
        disk_hash: str,
    ) -> builds_dto.SyncBoxesResult | builds_dto.SyncLocationsResult:
        body = builds_dto.ForwardSyncRequest.model_validate(
            {
                "direction": "forward",
                "path": path,
                "position": {"line": line, "character": character},
                "diskHash": disk_hash,
            }
        )
        return self._sync(project_id, artifact_id, body)

    def sync_inverse(
        self, project_id: str, artifact_id: str, *, page: int, x: float, y: float
    ) -> builds_dto.SyncBoxesResult | builds_dto.SyncLocationsResult:
        body = builds_dto.InverseSyncRequest.model_validate(
            {"direction": "inverse", "page": page, "x": x, "y": y}
        )
        return self._sync(project_id, artifact_id, body)

    def _sync(
        self, project_id: str, artifact_id: str, body: BaseModel
    ) -> builds_dto.SyncBoxesResult | builds_dto.SyncLocationsResult:
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/artifacts/{_seg(artifact_id)}/sync",
            json=body.model_dump(by_alias=True),
        )
        return _SYNC_RESULT.validate_python(resp.json())

    # -- bibliography ------------------------------------------------------------------

    def get_bibliography(
        self,
        project_id: str,
        *,
        query: str | None = None,
        cursor: str | None = None,
        limit: int | None = None,
    ) -> bib_dto.BibliographyIndex:
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/bibliography",
            params={"query": query, "cursor": cursor, "limit": limit},
        )
        return self._model(bib_dto.BibliographyIndex, resp)

    # -- reference library (read-only here; writes are made in the web UI) -------------

    def list_references(
        self,
        *,
        query: str | None = None,
        project_id: str | None = None,
        cursor: str | None = None,
        limit: int | None = None,
    ) -> library_dto.ReferenceList:
        """Search the library (``project_id``: only the references that project uses)."""
        resp = self._request(
            "GET",
            "/library/references",
            params={"query": query, "projectId": project_id, "cursor": cursor, "limit": limit},
        )
        return self._model(library_dto.ReferenceList, resp)

    def get_reference(self, reference_id: str) -> library_dto.Reference:
        resp = self._request("GET", f"/library/references/{_seg(reference_id)}")
        return self._model(library_dto.Reference, resp)

    def list_collections(self) -> library_dto.CollectionList:
        """The collections of the library (read-only here)."""
        return self._model(library_dto.CollectionList, self._request("GET", "/library/collections"))

    def export_library(
        self, *, project_id: str | None = None, reference_ids: list[str] | None = None
    ) -> str:
        """BibTeX of the library (or of a project's references / the given ids)."""
        ids = ",".join(reference_ids) if reference_ids else None
        resp = self._request("GET", "/library/export", params={"projectId": project_id, "ids": ids})
        return resp.text

    def propose_references(
        self, items: list[refprop_dto.ReferenceProposalInput]
    ) -> refprop_dto.ReferenceProposalResults:
        """Suggest references for the library; a person accepts or rejects each one."""
        body = refprop_dto.ReferenceProposalsRequest(items=items)
        resp = self._request(
            "POST", "/library/proposals", json=body.model_dump(mode="json", by_alias=True)
        )
        return self._model(refprop_dto.ReferenceProposalResults, resp)

    def list_reference_proposals(
        self, status: refprop_dto.ReferenceProposalStatus | None = None
    ) -> refprop_dto.ReferenceProposalList:
        """The tray (an ``mcp`` client sees only the proposals it made)."""
        resp = self._request("GET", "/library/proposals", params={"status": status})
        return self._model(refprop_dto.ReferenceProposalList, resp)

    def list_research_sessions(self, project_id: str) -> sessions_dto.ResearchSessionList:
        resp = self._request("GET", f"/projects/{_seg(project_id)}/research/sessions")
        return self._model(sessions_dto.ResearchSessionList, resp)

    def get_research_session(
        self, project_id: str, session_id: str
    ) -> sessions_dto.ResearchSessionDetail:
        """The session with its queries, oldest first."""
        path = f"/projects/{_seg(project_id)}/research/sessions/{_seg(session_id)}"
        return self._model(sessions_dto.ResearchSessionDetail, self._request("GET", path))

    def create_research_session(
        self, project_id: str, session: sessions_dto.ResearchSessionCreate
    ) -> sessions_dto.ResearchSession:
        path = f"/projects/{_seg(project_id)}/research/sessions"
        body = session.model_dump(mode="json", by_alias=True)
        return self._model(sessions_dto.ResearchSession, self._request("POST", path, json=body))

    def update_research_session(
        self, project_id: str, session_id: str, changes: sessions_dto.ResearchSessionUpdate
    ) -> sessions_dto.ResearchSession:
        path = f"/projects/{_seg(project_id)}/research/sessions/{_seg(session_id)}"
        body = changes.model_dump(mode="json", by_alias=True, exclude_none=True)
        return self._model(sessions_dto.ResearchSession, self._request("PATCH", path, json=body))

    def record_research_query(
        self, project_id: str, session_id: str, query: sessions_dto.ResearchQueryCreate
    ) -> sessions_dto.ResearchQuery:
        path = f"/projects/{_seg(project_id)}/research/sessions/{_seg(session_id)}/queries"
        body = query.model_dump(mode="json", by_alias=True)
        return self._model(sessions_dto.ResearchQuery, self._request("POST", path, json=body))

    def list_research_candidates(
        self,
        project_id: str,
        *,
        session_id: str | None = None,
        status: refprop_dto.ReferenceProposalStatus | None = None,
    ) -> refprop_dto.ReferenceProposalList:
        """What was proposed for a project, by any agent, and what was decided."""
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/research/candidates",
            params={"sessionId": session_id, "status": status},
        )
        return self._model(refprop_dto.ReferenceProposalList, resp)

    def propose_reference_import(
        self, project_id: str, batch: refprop_dto.ReferenceImportRequest
    ) -> refprop_dto.ReferenceImport:
        """Propose references found for a project; a person decides on each one."""
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/research/imports",
            json=batch.model_dump(mode="json", by_alias=True),
        )
        return self._model(refprop_dto.ReferenceImport, resp)

    def get_reference_import(self, project_id: str, import_id: str) -> refprop_dto.ReferenceImport:
        path = f"/projects/{_seg(project_id)}/research/imports/{_seg(import_id)}"
        return self._model(refprop_dto.ReferenceImport, self._request("GET", path))

    def list_research_findings(self, project_id: str) -> reading_dto.ResearchFindingList:
        """Reviews, evidence and gaps of a project, with what was decided."""
        resp = self._request("GET", f"/projects/{_seg(project_id)}/research/findings")
        return self._model(reading_dto.ResearchFindingList, resp)

    def propose_paper_review(
        self, project_id: str, review: reading_dto.PaperReviewProposal
    ) -> reading_dto.ResearchFinding:
        return self._propose_finding(project_id, "reviews", review)

    def propose_evidence(
        self, project_id: str, evidence: reading_dto.EvidenceProposal
    ) -> reading_dto.ResearchFinding:
        return self._propose_finding(project_id, "evidence", evidence)

    def propose_research_gap(
        self, project_id: str, gap: reading_dto.ResearchGapProposal
    ) -> reading_dto.ResearchFinding:
        return self._propose_finding(project_id, "gaps", gap)

    def _propose_finding(
        self, project_id: str, what: str, body: BaseModel
    ) -> reading_dto.ResearchFinding:
        """The same content again returns the same finding; a person decides on it."""
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/research/findings/{what}",
            json=body.model_dump(mode="json", by_alias=True),
        )
        return self._model(reading_dto.ResearchFinding, resp)

    def get_research_credentials(self) -> research_dto.ResearchCredentials:
        """The provider keys set in Settings (never log or return them)."""
        resp = self._request("GET", "/research/credentials")
        return self._model(research_dto.ResearchCredentials, resp)

    def get_library_file(self, project_id: str) -> library_dto.LibraryFileStatus:
        """State of the project's generated ``pliego.bib``."""
        resp = self._request("GET", f"/projects/{_seg(project_id)}/library-file")
        return self._model(library_dto.LibraryFileStatus, resp)

    # -- git (local only: no remotes) --------------------------------------------------

    def git_status(self, project_id: str) -> git_dto.GitStatus:
        return self._model(
            git_dto.GitStatus, self._request("GET", f"/projects/{_seg(project_id)}/git/status")
        )

    def git_diff(self, project_id: str, path: str, *, staged: bool = False) -> git_dto.GitDiff:
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/git/diff",
            params={"path": path, "staged": True if staged else None},
        )
        return self._model(git_dto.GitDiff, resp)

    def git_log(self, project_id: str, *, limit: int | None = None) -> git_dto.GitLog:
        resp = self._request(
            "GET", f"/projects/{_seg(project_id)}/git/log", params={"limit": limit}
        )
        return self._model(git_dto.GitLog, resp)

    def git_init(self, project_id: str) -> git_dto.GitStatus:
        return self._model(
            git_dto.GitStatus, self._request("POST", f"/projects/{_seg(project_id)}/git/init")
        )

    def git_stage(
        self, project_id: str, paths: list[str], *, expected_status_token: str | None = None
    ) -> git_dto.GitStatus:
        return self._git_paths("stage", project_id, paths, expected_status_token)

    def git_unstage(
        self, project_id: str, paths: list[str], *, expected_status_token: str | None = None
    ) -> git_dto.GitStatus:
        return self._git_paths("unstage", project_id, paths, expected_status_token)

    def _git_paths(
        self, verb: str, project_id: str, paths: list[str], token: str | None
    ) -> git_dto.GitStatus:
        body = git_dto.GitPathsRequest.model_validate(
            {"paths": paths, "expectedStatusToken": token}
        )
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/git/{verb}",
            json=body.model_dump(by_alias=True, exclude_none=True),
        )
        return self._model(git_dto.GitStatus, resp)

    def git_commit(
        self,
        project_id: str,
        message: str,
        *,
        expected_status_token: str,
        identity: tuple[str, str] | None = None,
        remember_identity: bool = False,
    ) -> git_dto.GitCommitResult:
        """Commit the staged set the caller reviewed (``expected_status_token`` of the status
        they saw; a changed stage is a 409 ``GIT_STATUS_CHANGED``)."""
        body = git_dto.GitCommitRequest.model_validate(
            {
                "message": message,
                "expectedStatusToken": expected_status_token,
                "identity": {"name": identity[0], "email": identity[1]} if identity else None,
                "rememberIdentity": remember_identity,
            }
        )
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/git/commit",
            json=body.model_dump(by_alias=True, exclude_none=True),
        )
        return self._model(git_dto.GitCommitResult, resp)

    def get_git_identity(self) -> git_dto.GitIdentitySetting:
        return self._model(git_dto.GitIdentitySetting, self._request("GET", "/git/identity"))

    def set_git_identity(self, identity: tuple[str, str] | None) -> git_dto.GitIdentitySetting:
        body = git_dto.GitIdentityUpdate.model_validate(
            {"identity": {"name": identity[0], "email": identity[1]} if identity else None}
        )
        resp = self._request("PUT", "/git/identity", json=body.model_dump(by_alias=True))
        return self._model(git_dto.GitIdentitySetting, resp)

    # -- patch proposals ---------------------------------------------------------------

    def list_proposals(
        self,
        project_id: str,
        *,
        status: str | None = None,
        cursor: str | None = None,
        limit: int | None = None,
    ) -> proposals_dto.ProposalList:
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/proposals",
            params={"status": status, "cursor": cursor, "limit": limit},
        )
        return self._model(proposals_dto.ProposalList, resp)

    def get_proposal(self, project_id: str, proposal_id: str) -> proposals_dto.Proposal:
        resp = self._request("GET", f"/projects/{_seg(project_id)}/proposals/{_seg(proposal_id)}")
        return self._model(proposals_dto.Proposal, resp)

    def create_proposal(
        self,
        project_id: str,
        *,
        path: str,
        base_hash: str,
        unified_diff: str,
        idempotency_key: str | None = None,
    ) -> proposals_dto.Proposal:
        """Propose a patch (never touches the file). The mandatory ``Idempotency-Key`` is
        generated when omitted, which also makes the POST safe to retry."""
        body = proposals_dto.ProposalCreateRequest.model_validate(
            {"path": path, "baseHash": base_hash, "unifiedDiff": unified_diff}
        )
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/proposals",
            json=body.model_dump(by_alias=True),
            idempotency_key=idempotency_key or f"cli-{uuid.uuid4().hex}",
        )
        return self._model(proposals_dto.Proposal, resp)

    def approve_proposal(
        self, project_id: str, proposal_id: str, *, digest: str, base_hash: str
    ) -> proposals_dto.Proposal:
        """Approve the exact reviewed ``digest``/``base_hash`` (the API refuses ``mcp`` clients)."""
        body = proposals_dto.ProposalApproveRequest.model_validate(
            {"digest": digest, "baseHash": base_hash}
        )
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/proposals/{_seg(proposal_id)}/approve",
            json=body.model_dump(by_alias=True),
        )
        return self._model(proposals_dto.Proposal, resp)

    def reject_proposal(self, project_id: str, proposal_id: str) -> proposals_dto.Proposal:
        resp = self._request(
            "POST", f"/projects/{_seg(project_id)}/proposals/{_seg(proposal_id)}/reject"
        )
        return self._model(proposals_dto.Proposal, resp)

    def apply_proposal(
        self, project_id: str, proposal_id: str, *, digest: str
    ) -> proposals_dto.Proposal:
        body = proposals_dto.ProposalApplyRequest.model_validate({"digest": digest})
        resp = self._request(
            "POST",
            f"/projects/{_seg(project_id)}/proposals/{_seg(proposal_id)}/apply",
            json=body.model_dump(by_alias=True),
        )
        return self._model(proposals_dto.Proposal, resp)

    def list_activity(
        self, project_id: str, *, cursor: str | None = None, limit: int | None = None
    ) -> proposals_dto.ActivityList:
        resp = self._request(
            "GET",
            f"/projects/{_seg(project_id)}/activity",
            params={"cursor": cursor, "limit": limit},
        )
        return self._model(proposals_dto.ActivityList, resp)
