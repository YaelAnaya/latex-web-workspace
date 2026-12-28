---
name: paper-analysis
description: Analiza artículos científicos (PDF, texto completo o abstract) y genera una ficha por publicación con evidencia localizada por página, tabla o figura. Usar cuando el usuario pida leer, revisar o fichar artículos académicos o PDF de una investigación.
argument-hint: "[ids, títulos o PDF; vacío = siguiente lote]"
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/records.py *)
---

# Análisis de artículos

Solicitud: $ARGUMENTS

Lee antes `workflow.md` y `academic-integrity.md` en `${CLAUDE_SKILL_DIR}/../academic-research/references/`. Si el proyecto tiene su propia plantilla de ficha, úsala.

## Procedimiento

1. **Lote.** Toma lo solicitado o los siguientes sin revisar, primero los que tengan PDF local y mayor relevancia. Respeta el tamaño de lote configurado y guarda uno antes de empezar otro. Si un PDF no está registrado, regístralo con los metadatos de su portada.
2. **Texto.** Por orden: PDF local, leído completo por tramos con tablas, figuras y apéndices; texto en línea, solo en una plataforma autorizada en esta sesión (`institutional-access.md`); abstract. Si el PDF es ilegible, anótalo como incidencia y no generes ficha.
3. **Ficha.** Escribe `reviews/<id>.md`:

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

   - Localiza cada dato: `(p. 5, §4.2, Tabla 3)`. Si no hay numeración impresa, `p. PDF 5`.
   - Copia los valores con unidades y condiciones. Señala cualquier cifra que calcules tú.
   - Una ficha de abstract se sustituye al leer el texto completo; una de texto completo no se sobrescribe sin permiso.
4. **Registros.** Después de cada ficha, actualiza `review_status` y `full_text_available`, y corrige los metadatos que el documento desmienta, con `records.py set`. Al cerrar el lote, actualiza `progress.md`.

## Resultado

Por artículo, dos o tres frases: aportación y efecto sobre la investigación (la apoya, la cuestiona o le resta originalidad). Añade alcance, pendientes y siguiente lote.

## Validación

- `texto completo` solo si se leyó el documento entero.
- Toda cifra tiene localización.
- `records.py check` termina sin errores.
