# Integración con Pliego

Pliego es el gestor bibliográfico preferido, pero nunca un requisito. Detecta qué hay al empezar y continúa con archivos locales si falta.

## Detectar capacidades

Busca las herramientas por nombre entre las disponibles y usa solo las que existan. Hay dos servidores:

| Servidor | Herramientas útiles | Alcance |
|---|---|---|
| `latexws-mcp` | `get_project`, `list_files`, `read_file`, `get_bibliography`, `search_library`, `get_reference`, `list_research_sessions`, `get_research_session`, `list_research_candidates`, `get_import_proposal`; con `--allow-research`: `create_research_session`, `record_search_query`, `update_research_session`, `complete_research_session`; con `--allow-library-proposals`: `propose_reference_import` | un proyecto fijo, sin Internet |
| `pliego-research-mcp` | `list_providers`, `search_works`, `get_work`, `verify_citation`, `get_bibtex`, `check_library`, `propose_references`, `list_proposals` | la biblioteca; consulta las API que el usuario active |

Aún no existen, pero úsalas si aparecen: `list_collections`, `propose_paper_review`, `propose_evidence` y `propose_research_gap`. No simules que se ejecutaron.

Las API de `pliego-research-mcp` no sustituyen a las bases elegidas en el navegador: `search_works`, `get_work`, `verify_citation`, `get_bibtex` y `propose_references` las consultan. Úsalas solo si el usuario las autoriza para esta investigación.

## Proyecto vinculado

`latexws-mcp` se inicia con `--project` y no puede ver otros. Comprueba con `get_project` que es el de esta investigación. Si no coincide, no uses sus archivos como contexto y ofrece registrar otro servidor, que ejecuta el usuario:

`claude mcp add --scope user pliego-<proyecto> -- <ruta>/latexws-mcp --project <proyecto>`

No propongas quitar esa restricción.

## Registrar la búsqueda

Con `--allow-research`, además de los archivos de la investigación:

1. Mira `list_research_sessions`. Si la búsqueda ya existe, lee sus consultas con `get_research_session` y las decisiones con `list_research_candidates`, incluidos los motivos de descarte. No repitas nada de eso.
2. Si no, `create_research_session` con las bases que autorizó el usuario y sus criterios.
3. Tras cada consulta, `record_search_query` con el texto exacto, el total que mostró la plataforma y los registros que examinaste. Si no viste el total, omítelo.
4. Al acabar, `complete_research_session` con las incidencias y lo pendiente en `notes`. Si te interrumpes, `update_research_session` con `status: paused`.

Usa como `idempotency_key` algo estable, por ejemplo `<investigación>-scopus-01`, para poder reintentar sin duplicar.

## Con propuestas

1. Comprueba qué DOI ya están en la biblioteca y descarta duplicados.
2. Propón solo las publicaciones incluidas, en lotes de hasta 25:
   - Con `propose_reference_import`, el BibTeX del registro, con su base, la URL pública del artículo (nunca la del proxy), el motivo y el nivel de análisis. `verification_status` es `verified` solo si cotejaste los datos con la ficha de la editorial. En `summary` escribe con tus palabras; no copies el abstract.
   - `propose_references` admite DOI o ids que resuelvan los proveedores activos; no acepta BibTeX.
3. Lo que no se pueda proponer va a `import.bib`.
4. Informa de lo propuesto. Decide el usuario en Library → Proposals.

## Solo lectura o sin Pliego

1. Si hay lectura, busca duplicados con `search_library`.
2. Genera `bibliography/import.bib` con `records.py`.
3. Indica al usuario: Pliego → Library → Import, pegar o soltar el archivo y revisar cada fila antes de importar.

## Nunca

- Modificar la base SQLite ni `pliego.bib`, tampoco con `propose_patch`.
- Llamar a la API HTTP de Pliego desde la terminal para saltarse lo que no ofrece el MCP.
- Aprobar tus propias propuestas, sobrescribir documentos o eliminar referencias.
- Pedir claves de API en la conversación: se configuran en Pliego, Settings → Research.
