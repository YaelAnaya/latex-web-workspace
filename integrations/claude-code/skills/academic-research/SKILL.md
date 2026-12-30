---
name: academic-research
description: Coordina una investigación académica completa con acceso institucional en Chrome - búsqueda en bases de datos, selección, análisis, síntesis, brechas y verificación de citas, con salida a Pliego o BibTeX.
argument-hint: "[tema | Proyecto, Bases, Objetivo, Periodo, Máximo]"
disable-model-invocation: true
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/scripts/records.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/scripts/research.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/scripts/exchange.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/scripts/doctor.py *), Bash(uv run --quiet --script ${CLAUDE_SKILL_DIR}/scripts/pdf.py *)
---

# Investigación académica

Solicitud: $ARGUMENTS

Coordina las demás skills de investigación. `<academic-research>` es `${CLAUDE_SKILL_DIR}`.

## Antes de empezar

Lee `${CLAUDE_SKILL_DIR}/references/workflow.md`, `${CLAUDE_SKILL_DIR}/references/academic-integrity.md`, `${CLAUDE_SKILL_DIR}/references/data.md` y `~/.config/pliego-research/config.yaml`. Carga las demás referencias solo cuando la etapa las necesite.

## Decidir el alcance

| Lo que pide el usuario | Procedimiento |
|---|---|
| nada, un tema o una búsqueda nueva | flujo completo, abajo |
| continuar | `research.py locate <nombre>` y `checkpoint <dir> get`; retoma `next` y no repitas `do_not_repeat` |
| leer o fichar artículos | `${CLAUDE_SKILL_DIR}/../paper-analysis/SKILL.md` |
| comparar, estado del arte | `${CLAUDE_SKILL_DIR}/../research-synthesis/SKILL.md` |
| brechas u originalidad | `${CLAUDE_SKILL_DIR}/../research-gap/SKILL.md` |
| comprobar referencias | `${CLAUDE_SKILL_DIR}/../citation-verification/SKILL.md` |
| redactar o compilar el protocolo | `${CLAUDE_SKILL_DIR}/references/latex-workflow.md` |
| ver el avance | `research.py progress <dir>` |

Lee el archivo de cada etapa cuando llegues a ella y sigue su procedimiento.

## Flujo completo

1. La primera vez en esta sesión, ejecuta `python3 ${CLAUDE_SKILL_DIR}/scripts/doctor.py --chrome <connected|missing>`. Con `BLOCKED`, detente y explica la acción. Con `READY_WITH_FALLBACK`, di en una frase qué cambia y continúa.
2. Comprueba Claude in Chrome, abre el catálogo institucional y gestiona la autenticación: `references/institutional-access.md`, secciones 1 a 4. Si no hay navegador, ofrece trabajar con exportaciones manuales.
3. Localiza la investigación y recupera su contexto, también de Pliego si está conectado: `references/pliego-integration.md`.
4. Pregunta en una sola interacción lo indispensable que falte (`missing` de `research.py context`): bases, proyecto y objetivo. Guarda las respuestas con `context <dir> --set` y no vuelvas a preguntarlas.
5. Muestra los parámetros en pocas líneas y ejecuta la búsqueda con `${CLAUDE_SKILL_DIR}/../academic-search/SKILL.md`, desde su paso 2.
6. Propón las referencias en Pliego o entrega el BibTeX.
7. Guarda un checkpoint y presenta el informe final.

El análisis de textos completos, la síntesis y las brechas son etapas posteriores: propónlas, pero no las encadenes sin que el usuario lo pida.

## Resultado

Informe breve: bases y su estado de acceso, consultas, resultados mostrados y examinados, seleccionados, duplicados, trabajos principales y los que contradicen la propuesta, destino de las referencias, incidencias y siguiente paso.

## Validación

- Todo lo escrito está dentro de la investigación elegida.
- `records.py check` termina sin errores.
- El checkpoint y `progress.md` permiten retomar el trabajo en otra sesión.
- El informe no da por hecho nada que no se haya ejecutado.
