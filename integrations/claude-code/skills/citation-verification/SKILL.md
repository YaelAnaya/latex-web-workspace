---
name: citation-verification
description: Verifica referencias bibliográficas académicas - que existan, que sus metadatos sean correctos y que la fuente respalde lo que se le atribuye. Usar cuando el usuario pida comprobar citas, DOI, un archivo .bib o las referencias de un texto académico.
argument-hint: "[archivo .bib, .tex o .md, ids o citas]"
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/records.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/research.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/exchange.py *)
---

# Verificación de citas

Solicitud: $ARGUMENTS

Lee antes `workflow.md`, `academic-integrity.md` y `data.md` en `${CLAUDE_SKILL_DIR}/../academic-research/references/`.

## Procedimiento

1. **Alcance.** Reúne las citas y localiza sus entradas. Ejecuta `research.py cite <archivos> --bib <bib>`, con `--research <dir>` y `--out <informe>` si hay una investigación: detecta claves sin entrada, repetidas o sin citar, metadatos incompletos, afirmaciones sin cita y cifras que no están en la evidencia. Es una comprobación mecánica: sus avisos sobre el texto son candidatos que debes leer. Los documentos de Pliego se leen con `read_file` y se copian a `drafts/`; su bibliografía, con `get_bibliography`.
2. **Existencia y metadatos.** Coteja título, autores, año, publicación, páginas y DOI con la primera fuente disponible:
   1. Registros con `verification_status: verificado` y PDF locales.
   2. `verify_citation` de Pliego, si el usuario autoriza esos proveedores (`pliego-integration.md`).
   3. Las bases institucionales que elija el usuario (`institutional-access.md`).
3. **Respaldo.** Evaluación semántica, que hace la lectura y no el script. Si la cita acompaña una afirmación, localiza su evidencia con `evidence claim` y comprueba en la ficha o el texto completo que la fuente la sostiene. El abstract solo basta si la afirmación aparece en él.
4. **Correcciones.** Muéstralas con su fuente. Aplica las de los registros de la investigación con `records.py set`; no edites el documento del usuario ni los `.bib` de Pliego sin su aprobación.

## Resultado

| Cita | Existencia | Metadatos | Respaldo | Fuente consultada |
|---|---|---|---|---|

- Existencia: `confirmada`, `no encontrada` o `no verificable`. "No encontrada" exige que las fuentes respondieran, y no prueba que la obra no exista.
- Metadatos: `correctos`, `discrepancia` (cuál) o `incompletos`.
- Respaldo: `respaldada`, `parcial`, `no respaldada` o `sin comprobar`.

## Validación

- Ninguna cita se confirma de memoria.
- Cada veredicto nombra la fuente consultada.
