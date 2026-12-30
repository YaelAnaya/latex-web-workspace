---
name: research-synthesis
description: Sintetiza literatura científica ya analizada en una matriz comparativa y un estado del arte por temas, con citas. Usar cuando el usuario pida comparar artículos académicos, redactar antecedentes o el estado del arte de una investigación.
argument-hint: "[proyecto o tema a enfatizar]"
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/records.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/research.py *)
---

# Síntesis de la literatura

Solicitud: $ARGUMENTS

Lee antes `workflow.md`, `academic-integrity.md` y `data.md` en `${CLAUDE_SKILL_DIR}/../academic-research/references/`. Si el proyecto define su propio procedimiento de síntesis o de protocolo, síguelo.

## Procedimiento

1. **Base disponible.** Lee el contexto, los registros, la bitácora y todas las fichas. Indica cuántas hay por alcance y relevancia. Sin fichas, detente y propón `/paper-analysis`. Con menos de diez de texto completo, continúa y advierte que las conclusiones son preliminares.
2. **Matriz.** Genérala desde las fichas con `research.py matrix`, con columnas acordes con la pregunta, y revisa que ninguna celda pierda sus condiciones. Copia la versión que apruebes en `synthesis/comparison-matrix.md`. Conserva "No reportado".
3. **Estado del arte.** Actualiza `synthesis/state-of-the-art.md`, organizado por temas y no artículo por artículo: compara enfoques, acuerdos y desacuerdos, y las condiciones de cada resultado.
4. **Evidencia contradictoria.** Dedica un apartado a lo que cuestiona la propuesta: `evidence list --type contradictory` y `--type limitation`.

Usa solo publicaciones con ficha. Las basadas en el abstract sitúan un trabajo, pero no sustentan resultados cuantitativos. Si falta evidencia, dilo y propón una búsqueda; no la aportes de memoria. Muestra qué cambiaría antes de reemplazar texto escrito por el usuario.

## Resultado

Hallazgos principales, desacuerdos, evidencia contraria y lagunas de cobertura. Para brechas y enfoques de investigación, propón `/research-gap`.

## Validación

- Cada afirmación científica lleva `[@id]` y `research.py cite` termina sin errores.
- `progress.md` está actualizado.
