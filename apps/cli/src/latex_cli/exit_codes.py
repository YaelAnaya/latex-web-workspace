"""Process exit codes (docs/CLI_MCP.md §2) and the CLI's own error type."""

from __future__ import annotations

from enum import IntEnum


class ExitCode(IntEnum):
    OK = 0
    FAILURE = 1  # generic failure
    USAGE = 2  # bad flags / arguments / missing confirmation
    FORBIDDEN = 3  # HTTP 403: cross-origin refusal or a client guard rail (HUMAN_REQUIRED ...)
    NOT_FOUND = 4  # project, file, build, artifact ... does not exist
    CONFLICT = 5  # 409/412/428, refusing to overwrite
    BUILD_FAILED = 6  # the build ran and failed
    TIMEOUT = 7  # timeout, canceled, interrupted (Ctrl+C)
    UNAVAILABLE = 8  # API/Docker unreachable or not ready


class CliError(Exception):
    """A failure with a user-facing message and a definite exit code."""

    def __init__(
        self,
        message: str,
        exit_code: ExitCode = ExitCode.FAILURE,
        *,
        code: str = "ERROR",
        hint: str | None = None,
        extensions: dict[str, object] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.exit_code = exit_code
        self.code = code
        self.hint = hint
        self.extensions = extensions or {}


def usage_error(message: str, *, hint: str | None = None) -> CliError:
    return CliError(message, ExitCode.USAGE, code="USAGE", hint=hint)
