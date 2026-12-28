# Academic research skills for Claude Code

Global skills to search, screen, read and synthesise literature from any directory, through your
institution's databases and Claude in Chrome. Pliego is used when it is connected and is not
required. Decision: [ADR-0012](../../docs/adr/ADR-0012-global-research-skills.md).

| Command | What it does | Started by |
|---|---|---|
| `/academic-research` | the whole flow: access, search, screening, references, report | you |
| `/academic-search` | searches and records publications | you |
| `/paper-analysis` | one review sheet per article, with located evidence | you or Claude |
| `/research-synthesis` | comparison matrix and state of the art | you or Claude |
| `/research-gap` | tests a proposal and its gaps against what was reviewed | you or Claude |
| `/citation-verification` | checks that references exist, are correct and support the claim | you or Claude |

## Install, update, uninstall

From this directory, with the Python of macOS and without sudo:

```bash
python3 install.py             # install or update
python3 install.py status      # compare the installed copies with this repository
python3 install.py uninstall   # remove the skills
```

- Copies go to `~/.claude/skills/`. The manifest is `~/.config/pliego-research/installed.json`.
- If a skill of the same name exists, or you edited an installed file, nothing is changed. With
  `--force` the current version is first moved to `~/.config/pliego-research/backups/`.
- Uninstalling keeps your configuration, your edited files and your research.
- To change a skill, edit it here and run the installer again.

## Configuration

`~/.config/pliego-research/config.yaml` is created once from
[`config.example.yaml`](config.example.yaml) and never overwritten. Change the institution, the
defaults and the research folder there. A research kept elsewhere is listed under `projects`:

```yaml
projects:
  microedge: ~/dev/microedge-research
```

Never put credentials in it.

## Use

```text
/academic-research
/academic-research TinyML model deployment
/academic-search Actualización remota de modelos en ESP32
/paper-analysis
/research-gap MicroEdge

/academic-research
Proyecto: MicroEdge.
Bases: Scopus, IEEE Xplore y SpringerLink.
Objetivo: Identificar antecedentes sobre actualización remota de modelos en microcontroladores.
Periodo: 2018-actualidad.
Máximo: 30 artículos.
```

Claude opens the catalogue; you sign in, in Chrome. A new research is a folder in
`~/Documents/AcademicResearch/`. To bring its references to Pliego: Library → Import, with
`bibliography/import.bib`.

### Pliego's MCP servers

Optional; see [MCP_CLIENTS.md](../../docs/MCP_CLIENTS.md). `latexws-mcp` is bound to one project, so
register one per project, under different names:

```bash
claude mcp add --scope user pliego-thesis -- <venv>/bin/latexws-mcp --project thesis \
  --allow-research --allow-library-proposals
claude mcp add --scope user pliego-research -- <venv>/bin/pliego-research-mcp --allow-propose
```

With the development stack add `--base-url http://127.0.0.1:8000`.

Step by step, in Spanish: [CLAUDE_RESEARCH_GUIDE.md](../../docs/CLAUDE_RESEARCH_GUIDE.md).

## Tests

`uv run pytest integrations/claude-code/tests` covers the installer, the instructions' references
and the record keeping, including that Pliego's own parser accepts the BibTeX. It uses no browser
and no institutional access.

### Manual test

Not automated, because it needs your login. Start in a directory that is not a research project.

1. `claude --chrome`, then `/academic-research`. The catalogue opens by itself, in Claude's tab
   group, and your other tabs are untouched.
2. If a login appears, Claude stops and asks you to sign in. Do it in Chrome and say "continúa".
3. The databases offered are the ones in the catalogue. Choose one; the others are not opened.
4. Give a test project (`prueba`), an objective and a maximum of 3. The search uses the
   institutional link, not the public address.
5. In `~/Documents/AcademicResearch/prueba/` check `screening.csv`, `import.bib`, `search-log.md`
   and `progress.md`. No URL is the proxy's and there is no session data.
6. Close Claude Code and Chrome. Reopen from another directory and run
   `/academic-research continuar prueba`: it resumes without repeating the search.
7. Import `import.bib` in Pliego and check the preview.
8. With `/chrome` disconnected, `/academic-search` explains how to connect it and does not search by
   other means.
9. With an MCP server connected, repeat 4: works already in the library are reported.
