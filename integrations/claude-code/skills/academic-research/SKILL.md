---
name: academic-research
description: Coordina una investigación académica completa con acceso institucional en Chrome - búsqueda en bases de datos, selección, análisis, síntesis, brechas y verificación de citas, con salida a Pliego o BibTeX.
argument-hint: "[tema | Proyecto, Bases, Objetivo, Periodo, Máximo]"
disable-model-invocation: true
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/scripts/records.py *)
---

# Investigación académica

Solicitud: $ARGUMENTS

Coordina las demás skills de investigación. `<academic-research>` es `${CLAUDE_SKILL_DIR}`.

## Antes de empezar

Lee `${CLAUDE_SKILL_DIR}/references/workflow.md`, `${CLAUDE_SKILL_DIR}/references/academic-integrity.md` y `~/.config/pliego-research/config.yaml`. Carga las demás referencias solo cuando la etapa las necesite.

## Decidir el alcance

| Lo que pide el usuario | Procedimiento |
|---|---|
| nada, un tema o una búsqueda nueva | flujo completo, abajo |
| continuar | lee `progress.md` y retoma el siguiente paso |
| leer o fichar artículos | `${CLAUDE_SKILL_DIR}/../paper-analysis/SKILL.md` |
| comparar, estado del arte | `${CLAUDE_SKILL_DIR}/../research-synthesis/SKILL.md` |
| brechas u originalidad | `${CLAUDE_SKILL_DIR}/../research-gap/SKILL.md` |
| comprobar referencias | `${CLAUDE_SKILL_DIR}/../citation-verification/SKILL.md` |

Lee el archivo de cada etapa cuando llegues a ella y sigue su procedimiento.

## Flujo completo

1. Comprueba Claude in Chrome, abre el catálogo institucional y gestiona la autenticación: `references/institutional-access.md`, secciones 1 a 4. Si no hay navegador, ofrece trabajar con exportaciones manuales.
2. Localiza la investigación y recupera su contexto, también de Pliego si está conectado: `references/pliego-integration.md`.
3. Pregunta en una sola interacción lo indispensable que falte: bases, proyecto y objetivo. No repitas lo que el usuario ya indicó.
4. Muestra los parámetros en pocas líneas y ejecuta la búsqueda con `${CLAUDE_SKILL_DIR}/../academic-search/SKILL.md`, desde su paso 2.
5. Propón las referencias en Pliego o entrega el BibTeX.
6. Presenta el informe final.

El análisis de textos completos, la síntesis y las brechas son etapas posteriores: propónlas, pero no las encadenes sin que el usuario lo pida.

## Resultado

Informe breve: bases y su estado de acceso, consultas, resultados mostrados y examinados, seleccionados, duplicados, trabajos principales y los que contradicen la propuesta, destino de las referencias, incidencias y siguiente paso.

## Validación

- Todo lo escrito está dentro de la investigación elegida.
- `records.py check` termina sin errores.
- `progress.md` permite retomar el trabajo en otra sesión.
- El informe no da por hecho nada que no se haya ejecutado.
