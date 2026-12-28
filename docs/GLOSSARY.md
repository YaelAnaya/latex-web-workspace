# Glossary

The vocabulary of Pliego. **English is the source language**: a term is defined here first, the
code and the English catalog (`apps/web/src/lib/i18n/en.ts`) use it as written, and every other
language translates it ([ADR-0008](adr/ADR-0008-vocabulary.md)). One word names one thing; when a
new concept needs a name, add it here before writing code or copy.

## Terms

| Term | Spanish | Meaning | In code |
|---|---|---|---|
| **Project** | Proyecto | What you open, build and version: one folder with its root file, settings, trust and Git repository. The unit of compilation and portability. | `project`, `/projects/{projectId}` |
| **Project folder** | Carpeta del proyecto | The directory of one project, directly under the projects root. | `root_relative_path`, `rootAvailable`, `PROJECT_FOLDER_UNAVAILABLE` |
| **Root file** | Archivo raíz | The `.tex` file a project compiles from. | `rootTex` |
| **Projects root** | Raíz de proyectos | The one mounted directory that holds every project folder. The browser never sees anything above it. | `projects_root`, `LATEXWS_PROJECTS_ROOT`, `/projects-root/directories`, `PROJECTS_ROOT_UNAVAILABLE`, doctor check `projects_root` |
| **Space** | Espacio | A named group of projects in the sidebar. It only organises: it has no files and no settings, a project is in at most one, and deleting it deletes nothing else. | `space`, `/spaces/{spaceId}`, `Project.spaceId`, tables `space` and `space_project` |
| **Editor** | Editor | The screen of one open project: explorer, source, PDF and panels. | route `/projects/$projectId`, i18n namespace `editor.*`, `ProjectEditor` |
| **Project session** | Sesión | What the editor restores for a project: open tabs, cursors and layout. | `ProjectSessionState`, `/projects/{id}/session` |
| **Library** | Biblioteca | The global bank of references, shared by every project. | `library`, `reference`, `/library/references` |
| **Reference proposal** | Propuesta | A reference an agent suggests for the library, waiting for a person to accept or dismiss it. | `reference_proposal`, `/library/proposals` |
| **Research session** | Sesión de investigación | The record of a literature search for a project: objective, authorised databases, criteria and each query as it was run. | `research_session`, `/projects/{projectId}/research/sessions` |
| **Candidate** | Candidato | A reference proposal seen from the project it was found for. | `/projects/{projectId}/research/candidates` |
| **Provider** | Proveedor | A scholarly database the research server can ask: IEEE Xplore, Scopus or Springer Nature. | `pliego_research.providers` |

## Retired words

**Workspace** is not a term of the product. It used to name four things at once: the group of
projects (now *space*), the mounted directory (now *projects root*), the screen of an open project
(now *editor*) and the product itself. Do not use it for anything new.

It survives only where a name is persisted or belongs to someone else:

| Where | Why it stays |
|---|---|
| `WORKSPACE_DIR`, `--workspace-dir`, `--include-workspace`, `workspace.tar.gz`, the container path `/workspace`, the default directory `.data/workspace` | Deployment names stored in instance files, backups and volumes; renaming them needs a compatibility plan (ADR-0008, pending). `LATEXWS_WORKSPACE_DIR` is an accepted alias of `LATEXWS_PROJECTS_ROOT`. |
| Migrations `0003_workspaces`, `0004_single_workspace` | History. `0006_spaces` renames the tables. |
| `workspace/…` LSP methods, `[tool.uv.workspace]`, `pnpm-workspace.yaml` | Terms of the Language Server Protocol and of the package managers. |
| MCP server name `latex-workspace`, "LaTeX Web Workspace" in titles | The product is called **Pliego**; replacing the old name everywhere is a separate decision. |

## Languages

- The English catalog defines the keys and their type (`Catalog`); `es.ts` must provide exactly the
  same keys, which the compiler enforces. English is also the default and the fallback language.
- A Spanish term follows the English one. If the English term changes, the Spanish one is reviewed
  in the same change.
