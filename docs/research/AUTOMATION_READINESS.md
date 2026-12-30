# Disponibilidad de la automatización de la investigación

Auditoría e implementación de la Fase 0, 2026-12-28. Decisión de diseño: [ADR-0015](../adr/ADR-0015-research-automation.md).
Para repetir la comprobación: `/research-doctor`.

**Estado general: `READY_WITH_FALLBACK`.** Ninguna búsqueda bibliográfica real se ejecutó durante la preparación.

**Actualización, 2026-12-29.** Pliego también guarda fichas, evidencias y brechas, que decide una persona ([ADR-0018](../adr/ADR-0018-research-findings.md)). Los archivos de la investigación siguen siendo el registro de trabajo. La matriz describe la Fase 0.

## Matriz

| Capacidad | Estado | Implementación | Prueba | Bloqueo |
|---|---|---|---|---|
| T01 Skills globales | VERIFIED | 7 skills, `install.py` | instalación idempotente; `/research-doctor` y `/academic-research` invocadas con `claude -p` desde carpetas ajenas | — |
| T02 Preflight | VERIFIED | `doctor.py` | Pliego apagado y encendido (reales); herramientas, permisos, carpetas y configuración (simulados) | — |
| T03 Navegador institucional | VERIFIED_WITH_FALLBACK | `institutional-access.md`, `platforms/` | catálogo abierto en Chrome; las 4 bases localizadas; IEEE lleva al acceso remoto | la sesión de la UABC la inicia el usuario |
| T04 Contexto | VERIFIED | `research.py context`, `locate` | recuperación por nombre, vínculo con Pliego, investigaciones separadas | — |
| T05 Referencias | VERIFIED | MCP de Pliego y `exchange.py` | BibTeX, RIS y CSV; duplicados, malformados y reintentos; propuesta aceptada en un Pliego real de prueba | — |
| T06 Sesiones | VERIFIED | MCP de Pliego y `research.py session` | dos sesiones, consulta repetida rechazada, recuperación en otro proceso | — |
| T07 Selección y duplicados | VERIFIED | `records.py`, `research.py screen` | preprint, corrección y versión extendida enlazados; `screening.csv` | — |
| T08 PDF | VERIFIED | `pdf.py` | PDF sintéticos y un artículo real de IEEE de 6 páginas; dañado, escaneado, vacío, incompleto, equivocado y protegido con contraseña | — |
| T09 Fichas | VERIFIED | `research.py review` | guardar, recuperar, ampliar con el texto completo | — |
| T10 Evidencias | VERIFIED | `research.py evidence` | a favor y en contra, por referencia y tema, evidencia insuficiente | — |
| T11 Brechas y matrices | VERIFIED | `research.py gap`, `matrix` | `substantiated` rechazada sin búsqueda de refutación; Markdown y LaTeX | — |
| T12 Citas | VERIFIED | `research.py cite` | clave inexistente, sin citar, cifra ausente de la evidencia, afirmación sin cita | el respaldo semántico lo evalúa la lectura |
| T13 Checkpoints | VERIFIED | `research.py checkpoint` | interrupción simulada; un Claude Code nuevo continuó en el registro correcto | — |
| T14 LaTeX | VERIFIED_WITH_FALLBACK | MCP de Pliego y borradores | propuesta, aprobación humana, aplicación, compilación y PDF en un Pliego de prueba; BibLaTeX con Biber aparte | el registro actual no tiene `--allow-propose` ni `--allow-build`; Biber, abajo |
| T15 Extremo a extremo | VERIFIED | `test_mcp_research_e2e.py` | pasos 5 a 19 automatizados; 1 a 4 comprobados a mano | — |
| T16 Opcionales | DEFERRED | — | informes, CSV y BibTeX ya cubiertos por T05, T07 y T11 | colecciones: disponibles desde el 2026-12-29 (`list_collections`, ADR-0016) |

## Detalle

Prioridad P0 en todas, salvo T16 (P1). Los scripts están en `integrations/claude-code/skills/academic-research/scripts/` y sus pruebas en `integrations/claude-code/tests/`.

| ID | Objetivo | Al empezar | Depende de |
|---|---|---|---|
| T01 | usar las skills desde cualquier carpeta | PARTIAL: 6 skills, sin registro estructurado | Claude Code |
| T02 | saber si se puede investigar | MISSING | T01, Pliego |
| T03 | consultar las bases con la sesión del usuario | PARTIAL: sin guías por plataforma | Claude in Chrome, UABC |
| T04 | no repetir preguntas ni mezclar investigaciones | PARTIAL: Markdown suelto | T01 |
| T05 | llevar referencias a la biblioteca | PARTIAL: sin lectura de exportaciones | Pliego |
| T06 | registrar qué se buscó | VERIFIED en Pliego; MISSING sin él | Pliego, opcional |
| T07 | justificar cada decisión | PARTIAL: los preprints se confundían | T05 |
| T08 | leer y localizar | MISSING: no hay `poppler` | `uv` |
| T09 a T11 | analizar con evidencia | PARTIAL: Markdown sin validar | T07, T08 |
| T12 | comprobar citas | PARTIAL: instrucciones | T10 |
| T13 | reanudar | PARTIAL: `progress.md` | T06 |
| T14 | llevar el análisis al documento | VERIFIED en Pliego; sin instrucciones | Pliego |

## Consolidación de herramientas

| Se pidió | Se resuelve con |
|---|---|
| `find_duplicate_references`, `preview_reference_import` | `exchange.py convert` y `report`; Pliego repite la comprobación al proponer |
| `save_screening_result`, `classify_reference` | `research.py screen save` |
| `list_reference_attachments`, `read_reference_document`, `extract_document_text`, `get_document_metadata`, `search_document_text` | `pdf.py batch`, `text`, `info`, `search` |
| `save_*`, `get_*`, `list_*` de fichas, evidencias y brechas | `research.py review`, `evidence`, `gap` |
| `compare_research_alternatives`, `generate_comparison_matrix` | `gap compare`, `matrix` |
| `validate_citations`, `find_missing_references`, `find_uncited_references`, `identify_unsupported_claims`, `verify_reference_metadata` | `research.py cite`; los metadatos se cotejan con el registro guardado, no con la editorial |
| `save_research_checkpoint`, `get_research_checkpoint`, `resume_research`, `get_research_progress` | `checkpoint save` y `get`, `progress` |
| estado `interrupted` | en los archivos; en Pliego se guarda como `paused` |

## Limitaciones externas

- **Sesión de la UABC.** No había sesión abierta. Iniciar sesión, buscar, filtrar y exportar en Scopus, ScienceDirect y SpringerLink con estas guías queda por validar en la primera sesión autorizada.
- **Condiciones de IEEE.** Exigen consentimiento escrito para usar su contenido con sistemas de IA (ADR-0011). Decide el usuario en cada proyecto; la alternativa es exportar a mano.
- **Biber en este Mac no arranca**: el binario universal de TeX Live falla al extraerse con `lipo`. Con una copia reducida a arm64, un documento BibLaTeX compiló sin citas pendientes. No afecta a BibTeX. No se modificó TeX Live.
- **Registro del MCP.** `pliego-thesis` solo se ve desde la carpeta de este repositorio, y apunta al proyecto `thesis`, que es una copia del documento de prueba.
