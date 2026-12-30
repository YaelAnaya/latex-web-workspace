---
name: research-gap
description: Identifica y pone a prueba brechas de investigación a partir de literatura académica ya revisada, evalúa la originalidad de una propuesta de tesis o artículo y plantea enfoques. Usar cuando el usuario pregunte por brechas científicas, originalidad o enfoques de investigación.
argument-hint: "[proyecto o propuesta]"
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/research.py *)
---

# Brechas de investigación

Solicitud: $ARGUMENTS

Lee antes `workflow.md`, `academic-integrity.md` y `data.md` en `${CLAUDE_SKILL_DIR}/../academic-research/references/`. Respeta las secciones y rutas propias del proyecto, si las tiene.

## Procedimiento

1. **Base.** Lee el contexto o la propuesta, las fichas, las evidencias, la síntesis y las sesiones. Si no hay fichas de texto completo, limita el resultado a brechas candidatas con confianza baja y dilo.
2. **Contraste de la propuesta.** Clasifica cada característica o afirmación: ya resuelta, parcialmente resuelta, cuestionada o sin evidencia encontrada, con sus citas.
3. **Brechas.** Para cada una indica:
   - Evidencia que la sustenta y trabajos que la cubren en parte.
   - Tipo: científica, metodológica, tecnológica o de aplicación. Una función que falta en una herramienta no es por sí sola una brecha científica.
   - Confianza (alta, media o baja), según la cobertura de las búsquedas y el alcance de las fichas.
   - Qué hallazgo la invalidaría y la consulta que lo comprobaría.

   Guárdala con `gap save`. Empieza como `candidate`. Solo pasa a `substantiated` después de ejecutar esa consulta (`refutes: true`) y examinar sus resultados; si aparece un trabajo que la cubre, `challenged` o `refuted`. Si falta la búsqueda, propónla: no la des por hecha.
4. **Enfoques.** Si el usuario lo pide o la propuesta no se sostiene, plantea hasta tres que difieran en el problema: pregunta, hipótesis contrastable y nula, variables, métricas, línea base, viabilidad, originalidad potencial y riesgos. No inventes umbrales. Compáralos con `gap compare`, recomienda uno y deja que el usuario elija.

Guarda el resultado en `synthesis/research-gaps.md` y actualiza `progress.md`. No modifiques la propuesta del usuario sin su aprobación.

## Resultado

Qué partes de la propuesta se sostienen, cuáles no, las brechas ordenadas por confianza y la siguiente comprobación.

## Validación

- Ninguna brecha se apoya solo en abstracts sin indicarlo.
- La originalidad se expresa como potencial y limitada a las búsquedas realizadas.
