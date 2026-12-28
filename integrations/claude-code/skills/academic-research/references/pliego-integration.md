# Integración con Pliego

Pliego es el gestor bibliográfico preferido, pero nunca un requisito. Detecta qué hay al empezar y continúa con archivos locales si falta.

## Detectar capacidades

Busca las herramientas por nombre entre las disponibles y usa solo las que existan. Hay dos servidores:

| Servidor | Herramientas útiles | Alcance |
|---|---|---|
| `latexws-mcp` | `get_project`, `list_files`, `read_file`, `get_bibliography`, `search_library` | un proyecto fijo, sin Internet |
| `pliego-research-mcp` | `list_providers`, `search_works`, `get_work`, `verify_citation`, `get_bibtex`, `check_library`, `propose_references`, `list_proposals` | la biblioteca; consulta las API que el usuario active |

Aún no existen, pero úsalas si aparecen: `get_reference`, `list_collections`, `list_research_sessions`, `create_research_session`, `record_search_query`, `propose_reference_import`, `get_import_proposal`, `propose_paper_review`, `propose_evidence` y `propose_research_gap`. No simules que se ejecutaron.

Las API de `pliego-research-mcp` no sustituyen a las bases elegidas en el navegador: `search_works`, `get_work`, `verify_citation`, `get_bibtex` y `propose_references` las consultan. Úsalas solo si el usuario las autoriza para esta investigación.

## Proyecto vinculado

`latexws-mcp` se inicia con `--project` y no puede ver otros. Comprueba con `get_project` que es el de esta investigación. Si no coincide, no uses sus archivos como contexto y ofrece registrar otro servidor, que ejecuta el usuario:

`claude mcp add --scope user pliego-<proyecto> -- <ruta>/latexws-mcp --project <proyecto>`

No propongas quitar esa restricción.

## Con propuestas

1. Comprueba qué DOI ya están en la biblioteca y descarta duplicados.
2. Propón solo las publicaciones incluidas. `propose_references` admite DOI o ids que resuelvan los proveedores activos; no acepta BibTeX.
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
