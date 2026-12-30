---
name: paper-analysis
description: Analiza artículos científicos (PDF, texto completo o abstract) y genera una ficha por publicación con evidencia localizada por página, tabla o figura. Usar cuando el usuario pida leer, revisar o fichar artículos académicos o PDF de una investigación.
argument-hint: "[ids, títulos o PDF; vacío = siguiente lote]"
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/records.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/research.py *), Bash(uv run --quiet --script ${CLAUDE_SKILL_DIR}/../academic-research/scripts/pdf.py *)
---

# Análisis de artículos

Solicitud: $ARGUMENTS

Lee antes `workflow.md`, `academic-integrity.md` y `data.md` en `${CLAUDE_SKILL_DIR}/../academic-research/references/`. Si el proyecto tiene su propia plantilla de ficha, úsala.

## Procedimiento

1. **Lote.** Toma lo solicitado o los primeros de `todo` en `research.py review <dir> list`: excluye lo ya analizado y ordena por PDF disponible y relevancia. Comprueba los PDF con `pdf.py batch <dir>`: si uno no corresponde a su registro, está incompleto, dañado o protegido, avisa y no lo analices. Respeta el tamaño de lote configurado y guarda uno antes de empezar otro. Si un PDF no está registrado, regístralo con los metadatos de su portada.
2. **Texto.** Por orden: PDF local, leído completo por tramos con `pdf.py text --pages`, tablas, figuras y apéndices incluidos; lo que el texto no recoja bien (tablas, figuras, páginas escaneadas), con `pdf.py render` y Read sobre la imagen; texto en línea, solo en una plataforma autorizada en esta sesión (`institutional-access.md`); abstract. Si el PDF es ilegible, anótalo como incidencia y no generes ficha.
3. **Ficha.** Guárdala con `research.py review <dir> save`, que valida las páginas y escribe `reviews/<id>.md`. Si el proyecto tiene plantilla propia, sus campos van en `extra` y el Markdown lo escribes tú con ella. Contenido:

   ```markdown
   # <Título>

   - **Referencia:** [@id] Autores (año). Publicación. DOI
   - **Alcance:** documento completo | páginas X–Y | abstract
   - **Fecha de análisis:** AAAA-MM-DD
   - **Relevancia:** A–F

   ## Contenido del artículo
   ### Problema y objetivo
   ### Metodología
   ### Aportación
   ### Materiales, datos o plataforma
   ### Resultados
   | Métrica | Resultado | Condiciones | Localización |
   |---|---|---|---|
   ### Limitaciones
   Declaradas por los autores y observadas en el análisis, por separado.
   ### Trabajo futuro

   ## Valoración para la investigación (interpretación)
   ### Relación con el objetivo
   ### Evidencia contradictoria
   ### Oportunidades
   ```

   - Localiza cada dato: `(p. 5, §4.2, Tabla 3)`. `page` es la página física; en `loc` usa la impresa o, si no hay, `p. PDF 5`.
   - Copia los valores con unidades y condiciones. Señala cualquier cifra que calcules tú.
   - Una ficha de abstract se sustituye al leer el texto completo; una de texto completo no se sobrescribe sin permiso (`--replace`).
4. **Evidencias.** De cada artículo guarda con `evidence save` los hallazgos que la investigación vaya a citar, los contrarios y las limitaciones incluidos. Confirma la página con `pdf.py search` antes de marcar `located`.
5. **Registros.** Después de cada ficha, actualiza `full_text_available` y corrige los metadatos que el documento desmienta, con `records.py set`. Al cerrar el lote, guarda un checkpoint y actualiza `progress.md`.

## Resultado

Por artículo, dos o tres frases: aportación y efecto sobre la investigación (la apoya, la cuestiona o le resta originalidad). Añade alcance, pendientes y siguiente lote.

## Validación

- `texto completo` solo si se leyó el documento entero.
- Toda cifra tiene localización.
- `records.py check` termina sin errores.
