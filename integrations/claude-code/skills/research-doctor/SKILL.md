---
name: research-doctor
description: Comprueba que todo lo que necesita una investigación académica funciona (Chrome, Pliego, permisos MCP, PDF, registros, LaTeX) sin modificar datos reales. Usar antes de empezar una investigación o cuando falle una herramienta.
argument-hint: "[proyecto de Pliego]"
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/doctor.py *)
---

# Preflight de investigación

Proyecto esperado: $ARGUMENTS

No busques publicaciones, no inicies sesión en ninguna base y no escribas en Pliego durante la comprobación.

## Procedimiento

1. **Chrome.** Carga las herramientas `mcp__claude-in-chrome__*` y pide el contexto de pestañas. Si responde, `connected`; si no existen o fallan, `missing`.
2. **Resto.** Ejecuta, con `--project <nombre>` si el usuario indicó uno:

   `python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/doctor.py --chrome <connected|missing>`

3. **Esta sesión.** El script arranca su propia copia del servidor MCP. Comprueba aparte que las herramientas de Pliego estén entre las tuyas. Si el script las ve y tú no, Claude Code se inició en otra carpeta o antes de registrarlas: indica cómo registrarlas para todas las carpetas o que se reinicie. Con eso, un `READY` baja a `READY_WITH_FALLBACK`, no a `BLOCKED`: se puede investigar guardando en archivos.

## Resultado

Empieza por el estado: `READY`, `READY_WITH_FALLBACK` o `BLOCKED`. Después, solo lo que requiere una acción: qué falla, qué consecuencia tiene y la acción exacta. No enumeres lo que funciona; di cuántas comprobaciones pasaron.

- `BLOCKED` solo si lo dice el script. No des por `READY` nada que el script no confirme.
- `READY_WITH_FALLBACK` permite investigar: explica qué se hará de otra manera.
- El acceso institucional no se comprueba aquí: depende del inicio de sesión del usuario en Chrome. Dilo en una frase.

Si pide un informe, añade `--all --out <archivo>`. Si todo está listo, termina con el comando para empezar: `/academic-research`.
