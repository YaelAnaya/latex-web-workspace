# Flujo común: configuración, espacio de trabajo y continuidad

## Prioridad de las instrucciones

Lo que pide el usuario > convenciones del proyecto de investigación > `~/.config/pliego-research/config.yaml` > valores por defecto de este documento.

Si falta la configuración, usa: resultados en español, búsquedas en inglés, desde 2018, 30 candidatos únicos, lotes de 5 y `~/Documents/AcademicResearch/` como raíz.

## Localizar la investigación

El directorio actual no tiene por qué ser el proyecto. Resuelve el destino en este orden y dilo antes de escribir:

1. El proyecto o la ruta que indique el usuario: `research.py locate <nombre>` lo busca en la configuración y en la raíz de investigaciones.
2. El directorio actual, solo si ya es una investigación: contiene `progress.md` y además `screening.csv` o `literature/articles.csv`.
3. Si no hay coincidencia, muestra las investigaciones existentes (`research.py list`) y pregunta si se usa una o se crea otra.

Nunca crees archivos de investigación en el directorio actual por defecto, ni mezcles datos de dos investigaciones.

### Proyectos con convenciones propias

Si el proyecto tiene `CLAUDE.md` o `.claude/skills/<nombre de esta skill>/SKILL.md`, léelos. Claude Code da prioridad a la skill personal sobre la del proyecto con el mismo nombre, así que la del proyecto no se carga sola. Respeta sus rutas, columnas, categorías y plantillas; de estas skills globales toma el acceso institucional, la integración con Pliego y el rigor académico.

### Estructura estándar

Créala con el script, que no sobrescribe nada:

`python3 <academic-research>/scripts/records.py init <raíz> <id> --title "<título>"`

| Ruta | Contenido |
|---|---|
| `context/research-context.md` | tema, objetivo, criterios y alcance |
| `searches/` | exportaciones de las plataformas |
| `screening.csv` | todos los registros, incluidos y excluidos |
| `bibliography/import.bib` | BibTeX de los incluidos, listo para Pliego |
| `papers/<id>.pdf` | textos completos que aporta el usuario |
| `reviews/<id>.md` | una ficha por publicación |
| `synthesis/` | matriz, estado del arte y brechas |
| `search-log.md` | una entrada por consulta |
| `progress.md` | estado y siguiente paso, para leer |
| `state/` | registro estructurado de `research.py`: `data.md` |
| `drafts/` | borradores de texto |
| `exports/` | tablas, informes y BibTeX generados |

Un proyecto con convenciones propias recibe solo `state/` y `exports/`, además de sus archivos.

## Definir la investigación

Reúne proyecto, tema, objetivo, bases, periodo, máximo, criterios de inclusión y exclusión e idiomas. Obtén lo que puedas de la petición, `context/`, `progress.md` y Pliego. Pregunta una sola vez, con todo agrupado, y solo por lo indispensable: proyecto, objetivo y bases. Para lo demás usa los valores por defecto y muéstralos.

Guarda lo que el usuario defina con `research.py context <dir> --set`, incluidos la fecha límite y el proyecto de Pliego vinculado. Lo extenso va en `context/research-context.md`. No vuelvas a preguntar lo que ya esté ahí.

## Registrar publicaciones

Usa `records.py add`; no edites a mano el CSV ni el BibTeX. El script asigna el `id`, detecta duplicados y mantiene ambos archivos coherentes. Consulta `records.py add --help` para el formato.

El `id` es la clave BibTeX y el nombre del PDF y de la ficha. No lo cambies una vez asignado.

## Continuidad

- Al empezar, `research.py checkpoint <dir> get` dice qué sigue y qué consultas no repetir. Si no hay checkpoint, lee `progress.md` y `search-log.md`. Si esa bitácora tiene consultas que no están en `state/`, regístralas antes de buscar en una sesión `anteriores`, con los datos que consten y sin completar los que falten: solo así se detectan las repetidas. No repitas una consulta completada, salvo que el usuario pida actualizarla.
- Guarda un checkpoint después de cada lote, no al final: sesión, plataforma, consulta, último registro, pendientes, bloqueos y `next`.
- Al terminar o interrumpirte, guarda el checkpoint, pon la sesión en `completed`, `paused` o `interrupted` y actualiza `progress.md`: última actividad, plataformas consultadas, totales, consultas pendientes, incidencias y siguiente paso.
- Para reanudar, parte de estos archivos. Los identificadores de pestañas no sobreviven a la sesión: vuelve a localizar cada plataforma desde el catálogo.
- Si se pierde Pliego o caduca la sesión institucional, guarda lo obtenido, anota la incidencia y continúa con lo que no dependa de ello.
