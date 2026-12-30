# Del análisis al documento LaTeX

Con las herramientas de un proyecto de Pliego (`pliego-integration.md`). El documento es del usuario: nada se escribe en él sin su aprobación.

## 1. Conocer el proyecto

`get_project` da el archivo raíz y el motor. Recorre `list_files` y sigue los `\input` e `\include` desde la raíz con `read_file`. Del preámbulo anota:

| Si encuentras | La bibliografía es |
|---|---|
| `\usepackage{biblatex}` con `backend=biber`, o sin backend | BibLaTeX y Biber: `\addbibresource`, `\parencite`, `\textcite` |
| `\usepackage{biblatex}` con `backend=bibtex` | BibLaTeX y BibTeX |
| `\bibliography{...}` con `\bibliographystyle` | BibTeX: `\cite`, o `\citep` y `\citet` con `natbib` |

Usa los comandos de cita y los paquetes que el documento ya usa. `pliego.bib` lo genera Pliego: no lo edites. Las claves válidas son las de `get_bibliography`; una referencia aceptada en la biblioteca no se puede citar hasta que el proyecto la usa.

## 2. Redactar

Cada afirmación científica parte de una evidencia guardada: búscala con `research.py evidence <dir> claim "<afirmación>"`. Con `insufficient` no la redactes como hecho; con `disputed` o `contradicted` presenta las dos partes. Las tablas salen de `research.py matrix <dir> --format tex` y necesitan `booktabs`, `longtable` y `array`.

## 3. Entregar

- **Cambiar un archivo que existe.** Con `propose_patch`: lee el archivo, calcula el diff sobre ese texto, envía su `baseHash` e informa. La propuesta caduca a los 15 minutos; la aprueba el usuario en Pliego. Si existe `apply_patch`, aplícala solo después; si no, la aplica él. Ante un conflicto, vuelve a leer y propón de nuevo.
- **Un capítulo nuevo.** `propose_patch` no crea archivos. Guarda el borrador en `<investigación>/drafts/<nombre>.tex`, pide al usuario que cree en Pliego el archivo con ese contenido y propón después solo la línea `\input`. No propongas el `\input` antes: el documento dejaría de compilar.
- **Sin `propose_patch`.** Guarda el borrador y, si toca un archivo que existe, el fragmento con el lugar exacto donde va.

No sobrescribas un borrador que el usuario haya editado: crea `<nombre>-2.tex`.

## 4. Comprobar

1. Antes de entregar: `research.py cite <borrador> --bib <bib> --research <dir>`. Como BibTeX sirve `bibliography/import.bib` o el que exporte Pliego. Resuelve todos los errores.
2. Compila con `start_build` o pide al usuario que compile. Lee `get_build`, `get_diagnostics` y, si hace falta, `get_build_logs`. Una cita sin definir aparece como advertencia aunque el PDF se genere.
3. `get_pdf_metadata` confirma que el PDF corresponde a la última versión (`stale: false`).

Un documento que compila no es un documento correcto: revisa que cada cita diga lo que se le atribuye.
