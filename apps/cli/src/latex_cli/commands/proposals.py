"""proposal list / show / approve / reject: human review of agent patch proposals."""

from __future__ import annotations

from typing import Annotated

import typer
from latexws_contracts.proposals import Proposal

from ..exit_codes import CliError, ExitCode, usage_error
from ..options import ProjectOpt, YesOpt
from ..output import table
from ..state import State, command, confirm

app = typer.Typer(help="Review patch proposals made by agents (CLI_MCP §3).", no_args_is_help=True)

ProposalOpt = Annotated[str, typer.Option("--proposal", help="Proposal UUID.")]


def describe(p: Proposal):  # noqa: ANN201
    def render(c) -> None:  # noqa: ANN001
        c.print(
            table(
                ["FIELD", "VALUE"],
                [
                    ["proposal", p.id],
                    ["status", p.status],
                    ["file", p.path],
                    ["proposed by", f"{p.proposer_label or '?'} ({p.proposer_kind or 'gone'})"],
                    [
                        "changes",
                        f"+{p.additions} -{p.deletions}" if p.additions is not None else "purged",
                    ],
                    ["base hash", p.base_hash],
                    ["digest", p.digest],
                    ["expires", p.expires_at.isoformat()],
                ],
            )
        )

    return render


@command(app, "list", help="List proposals, newest first.")
def list_proposals(
    st: State,
    project: ProjectOpt = None,
    status: Annotated[str | None, typer.Option("--status", help="Only this status.")] = None,
) -> None:
    p = st.project(project)
    result = st.client().list_proposals(p.id, status=status)

    def render(c) -> None:  # noqa: ANN001
        c.print(
            table(
                ["PROPOSAL", "STATUS", "FILE", "BY", "CHANGES", "EXPIRES"],
                [
                    [
                        i.id,
                        i.status,
                        i.path,
                        i.proposer_label or "?",
                        f"+{i.additions} -{i.deletions}" if i.additions is not None else "-",
                        i.expires_at.isoformat(),
                    ]
                    for i in result.items
                ],
            )
        )

    st.emit(result, render)


@command(app, "show", help="Show a proposal: actor, path, hashes, digest and the exact diff.")
def show(st: State, proposal: ProposalOpt, project: ProjectOpt = None) -> None:
    p = st.project(project)
    found = st.client().get_proposal(p.id, proposal)
    if st.json:
        st.emit(found)
        return
    describe(found)(st.out)
    # The diff is untrusted agent output: print it verbatim, never as markup.
    typer.echo(found.unified_diff if found.unified_diff is not None else "(diff purged)")


@command(app, "approve", help="Approve exactly the reviewed digest (human only).")
def approve(
    st: State,
    proposal: ProposalOpt,
    project: ProjectOpt = None,
    digest: Annotated[
        str | None,
        typer.Option("--digest", help="Digest you reviewed; required with --yes."),
    ] = None,
    yes: YesOpt = False,
) -> int | None:
    """Shows the exact diff and asks for confirmation. Non-interactive use needs both --yes
    and --digest of the proposal you reviewed (``proposal show``): a changed proposal is then
    refused (exit 5) instead of approved blindly."""
    if yes and not digest:
        raise usage_error("--yes needs --digest: approve only a digest you have reviewed")
    p = st.project(project)
    client = st.client()
    found = client.get_proposal(p.id, proposal)
    if digest and digest != found.digest:
        raise CliError(
            "the proposal changed since you reviewed it (digest mismatch); nothing approved",
            ExitCode.CONFLICT,
            code="DIGEST_MISMATCH",
        )
    if not yes:
        describe(found)(st.err)
        typer.echo(found.unified_diff or "(diff purged)", err=True)
        if not confirm(st, f"Approve this exact change to {found.path}?", yes=False):
            st.note("cancelled")
            return int(ExitCode.FAILURE)
    approved = client.approve_proposal(
        p.id, found.id, digest=found.digest, base_hash=found.base_hash
    )
    st.done(approved, f"Approved {approved.id} ({approved.status}); the proposer can now apply it.")
    return None


@command(app, "reject", help="Reject a proposal (its content is purged).")
def reject(st: State, proposal: ProposalOpt, project: ProjectOpt = None) -> None:
    p = st.project(project)
    rejected = st.client().reject_proposal(p.id, proposal)
    st.done(rejected, f"Rejected {rejected.id}.")
