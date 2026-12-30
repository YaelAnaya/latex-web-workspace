# Integración con Pliego

Pliego es el gestor bibliográfico preferido, pero nunca un requisito. Detecta qué hay al empezar y continúa con archivos locales si falta.

## Detectar capacidades

Busca las herramientas por nombre entre las disponibles y usa solo las que existan. Hay dos servidores:

| Servidor | Herramientas útiles | Alcance |
|---|---|---|
| `latexws-mcp` | `get_project`, `list_files`, `read_file`, `get_bibliography`, `search_library`, `get_reference`, `list_collections`, `list_research_sessions`, `get_research_session`, `list_research_candidates`, `get_import_proposal`, `list_research_findings`; con `--allow-research`: `create_research_session`, `record_search_query`, `update_research_session`, `complete_research_session`, `propose_paper_review`, `propose_evidence`, `propose_research_gap`; con `--allow-library-proposals`: `propose_reference_import` | un proyecto fijo, sin Internet |
| `pliego-research-mcp` | `list_providers`, `search_works`, `get_work`, `verify_citation`, `get_bibtex`, `check_library`, `propose_references`, `list_proposals` | la biblioteca; consulta las API que el usuario active |

Con `--allow-propose` hay además `propose_patch` y `get_proposal`, y con `--allow-build`, `start_build`: `latex-workflow.md`. Las fichas, evidencias y brechas se guardan siempre en la investigación (`data.md`) y, si existen las herramientas, también se proponen a Pliego.

Las API de `pliego-research-mcp` no sustituyen a las bases elegidas en el navegador: `search_works`, `get_work`, `verify_citation`, `get_bibtex` y `propose_references` las consultan. Úsalas solo si el usuario las autoriza para esta investigación.

## Proyecto vinculado

`latexws-mcp` se inicia con `--project` y no puede ver otros. Comprueba con `get_project` que es el de esta investigación y guárdalo como `pliego_project` en su contexto. Si no coincide, no uses sus archivos como contexto y ofrece registrar otro servidor, que ejecuta el usuario:

`claude mcp add --scope user pliego-<proyecto> -- <ruta>/latexws-mcp --project <proyecto>`

No propongas quitar esa restricción.

## Registrar la búsqueda

Con `--allow-research`, además de los archivos de la investigación:

1. Guarda el id de la sesión de Pliego en `pliego_session` y el de cada consulta en `pliego_query`. Mira `list_research_sessions`. Si la búsqueda ya existe, lee sus consultas con `get_research_session` y las decisiones con `list_research_candidates`, incluidos los motivos de descarte. No repitas nada de eso.
2. Si no, `create_research_session` con las bases que autorizó el usuario y sus criterios.
3. Tras cada consulta, `record_search_query` con el texto exacto, el total que mostró la plataforma y los registros que examinaste. Si no viste el total, omítelo.
4. Al acabar, `complete_research_session` con las incidencias y lo pendiente en `notes`. Si te interrumpes, `update_research_session` con `status: paused`.

Usa como `idempotency_key` algo estable, por ejemplo `<investigación>-scopus-01`, para poder reintentar sin duplicar.

## Con propuestas

1. Comprueba qué DOI ya están en la biblioteca y descarta duplicados.
2. Propón solo las publicaciones incluidas, en lotes de hasta 25:
   - Con `propose_reference_import`, los `items` que da `exchange.py proposal <dir> <ids>`: el BibTeX del registro, con su base, la URL pública del artículo (nunca la del proxy), el motivo y el nivel de análisis. `verification_status` es `verified` solo si cotejaste los datos con la ficha de la editorial. En `summary` escribe con tus palabras; no copies el abstract. Si una colección de `list_collections` corresponde al tema, añade su id como `collectionId`; el usuario decide si archiva ahí.
   - `propose_references` admite DOI o ids que resuelvan los proveedores activos; no acepta BibTeX.
3. Lo que no se pueda proponer se importa a mano: `exchange.py report <dir>`.
4. Informa de lo propuesto. Decide el usuario en Library → Proposals.

## Fichas, evidencias y brechas

Solo si existen `propose_paper_review`, `propose_evidence` y `propose_research_gap`, y después de guardarlas con `research.py`:

1. Mira `list_research_findings`: lo descartado no se vuelve a proponer, tampoco con otras palabras.
2. La referencia tiene que estar ya en la biblioteca: se identifica por su `citekey`.
3. En una ficha, `coverage` dice lo que leíste de verdad: `abstract`, `partial` o `full_text`.
4. En una evidencia, `source` exige la cita literal breve y su página. Lo que deduces es `interpretation`; lo que supones, `hypothesis`. Usa los mismos nombres de `dimension` que ya haya: son las columnas de la matriz.
5. Una brecha lleva los ids de su evidencia en Pliego y, en `counterSearch`, la búsqueda que intentó refutarla con su resultado.
6. Decide el usuario en la página Investigación del proyecto. No des por aceptado nada pendiente.

## Solo lectura o sin Pliego

1. Si hay lectura, busca duplicados con `search_library`.
2. Genera `exports/import.bib` y `exports/import-report.md` con `exchange.py report <dir>`. Con `--library <bib>`, exportado de Pliego, separa lo que ya está.
3. Indica al usuario: Pliego → Library → Import, pegar o soltar el archivo y revisar cada fila antes de importar.

## Nunca

- Modificar la base SQLite ni `pliego.bib`, tampoco con `propose_patch`.
- Llamar a la API HTTP de Pliego desde la terminal para saltarse lo que no ofrece el MCP.
- Aprobar tus propias propuestas, sobrescribir documentos o eliminar referencias.
- Pedir claves de API en la conversación: se configuran en Pliego, Settings → Research.
