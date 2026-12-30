# Registro estructurado

`research.py` guarda en `<investigación>/state/` lo que no cabe en el CSV: contexto, sesiones, criba, fichas, evidencias, brechas y el punto de trabajo. Los datos entran como JSON por stdin:

```bash
python3 <academic-research>/scripts/research.py evidence <dir> save <<'JSON'
[{"reference": "id", "claim": "...", "synthesis": "...", "page": 5, "type": "supporting", "verification": "located"}]
JSON
```

`research.py <comando> --help` lista los campos y valores admitidos: consúltalo la primera vez que uses cada uno. No edites `state/` a mano. Si un comando falla, no escribió nada: corrige el dato, no lo omitas.

| Para | Comando |
|---|---|
| encontrar una investigación desde cualquier carpeta | `list`, `locate <nombre>` |
| recuperar o guardar el contexto | `context <dir>`, `context <dir> --set` |
| sesiones y consultas | `session <dir> create\|query\|update\|get\|list\|export` |
| decisiones de selección | `screen <dir> save\|list\|export` |
| fichas | `review <dir> save\|get\|list` |
| evidencias | `evidence <dir> save\|list\|search\|claim\|get` |
| brechas y alternativas | `gap <dir> save\|list\|get\|compare` |
| matriz comparativa | `matrix <dir> [--columns a,b] [--format md\|tex\|csv]` |
| comprobar citas | `cite <archivos> --bib <bib> --research <dir> --out <informe>` |
| continuidad | `checkpoint <dir> save\|get`, `progress <dir>` |

Otros scripts, en la misma carpeta:

- `exchange.py convert <dir> <exportación> --database <base>` lee BibTeX, RIS o CSV, conserva el original en `searches/` y marca duplicados. `report <dir>` prepara `exports/import.bib` y su informe. `proposal <dir> [ids]` da los `items` de `propose_reference_import`.
- `uv run --quiet --script pdf.py info|text|search|outline|references|render <pdf>` y `batch <dir>`.

Las exportaciones van a `exports/` y se regeneran: no escribas ahí a mano.

## Qué se distingue

- **Total del buscador y examinados:** `platform_total` es lo que mostró la plataforma; `examined`, lo que leíste. No estimes ninguno.
- **Duplicado y versión:** solo el mismo DOI, o el mismo título, autor y año sin DOI que lo contradiga, se descarta como duplicado. Un preprint, una corrección o una versión extendida se conservan enlazados con `relation`. Con `possible`, decide mirando ambos registros o pregunta; no los fusiones.
- **Reportado e interpretado:** `reported` y `results` son lo que dicen los autores, con su página; `assessment` es tuyo. Lo omitido queda como "No reportado".
- **Localizado y verificado:** `located` significa que leíste la afirmación en esa página. Que el investigador la verificó solo puede decirlo él, con `evidence <dir> confirm <id>` en su terminal. No lo intentes tú ni lo des por hecho.
- **Brecha fundamentada:** `substantiated` exige evidencia localizada y una consulta con `refutes: true` que buscó trabajos que la desmintieran.
