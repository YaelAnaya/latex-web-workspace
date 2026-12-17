"""Event envelope and WebSocket control messages (``WS /api/v1/projects/{id}/events``).

Protocol:
1. A browser page of the app connects (an allowed ``Origin`` is required; no cookies or tokens).
2. Client sends ``subscribe`` or ``resume {epoch, lastSeq}`` as its first message.
3. Server answers ``subscribed {epoch, seq}`` followed by replayed envelopes, or
   ``resync_required {epoch, seq}`` (client must refetch state over REST), then live envelopes.
4. Server sends ``heartbeat`` periodically; client may send ``ping`` → ``pong``.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import Field

from ._base import CamelModel

EVENT_SCHEMA_VERSION: Literal[1] = 1

EventType = Literal[
    "document.changed",
    "file.created",
    "file.deleted",
    "file.renamed",
    "build.status",
    "build.log_available",
    "artifact.ready",
    "diagnostics.updated",
    "lsp.status",
    "proposal.changed",
    "lease.changed",
    "git.changed",
    "project.changed",
]


class EventEnvelope(CamelModel):
    schema_version: Literal[1] = EVENT_SCHEMA_VERSION
    epoch: str
    seq: int = Field(ge=1)
    project_id: str
    type: EventType
    data: dict[str, Any]


ProjectChange = Literal[
    "created",
    "registered",
    "settings",
    "trust",
    "unregistered",
    "lifecycle",
    "workspaces",
    "library",
]


class ProjectChangedData(CamelModel):
    change: ProjectChange


# --- client → server ---------------------------------------------------------


class SubscribeMessage(CamelModel):
    type: Literal["subscribe"]


class ResumeMessage(CamelModel):
    type: Literal["resume"]
    epoch: str = Field(max_length=64)
    last_seq: int = Field(ge=0)


class PingMessage(CamelModel):
    type: Literal["ping"]


ClientMessage = Annotated[
    SubscribeMessage | ResumeMessage | PingMessage, Field(discriminator="type")
]


# --- server → client control messages ---------------------------------------


class SubscribedMessage(CamelModel):
    type: Literal["subscribed"] = "subscribed"
    epoch: str
    seq: int = Field(description="Latest sequence number at subscription time")


class ResyncRequiredMessage(CamelModel):
    type: Literal["resync_required"] = "resync_required"
    epoch: str
    seq: int


class HeartbeatMessage(CamelModel):
    type: Literal["heartbeat"] = "heartbeat"
    epoch: str
    seq: int


class PongMessage(CamelModel):
    type: Literal["pong"] = "pong"


class ErrorMessage(CamelModel):
    type: Literal["error"] = "error"
    code: str
    detail: str
