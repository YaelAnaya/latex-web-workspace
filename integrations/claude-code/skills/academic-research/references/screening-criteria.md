# Selección y clasificación

Aplica primero los criterios del proyecto. Si no los hay, incluye los trabajos que aborden el tema o aporten fundamento, método o contraste, y excluye los que solo compartan vocabulario.

| `relevance` | Significado |
|---|---|
| `A` | antecedente directo |
| `B` | fundamento teórico |
| `C` | referencia metodológica |
| `D` | tecnología o aplicación relacionada |
| `E` | investigación complementaria |
| `F` | baja relevancia |

- `classification` de `screen save` equivale a esta tabla, en el mismo orden: `direct_background`, `theoretical_foundation`, `methodology`, `technological_reference`, `complementary` y `low_relevance`. Añade `contradictory_evidence` para lo que cuestiona la propuesta.
- Justifica en una o dos frases a partir del abstract, no solo del título. Si no hay abstract, dilo.
- Empieza por `Contradice:` si el trabajo cuestiona la propuesta o ya la resuelve.
- Los excluidos se conservan en el CSV con `decision: excluido` y su motivo. No se borran registros.

| Columna | Valores |
|---|---|
| `decision` | `incluido`, `excluido` |
| `abstract_available` | `sí`, `no` |
| `full_text_available` | `local`, `en línea`, `no`, `sin comprobar` |
| `verification_status` | `verificado` (cotejado en el registro de la plataforma), `parcial` (faltan datos o hay discrepancias), `pendiente` |
| `review_status` | `sin revisar`, `abstract`, `texto completo` |

Leer el abstract para seleccionar no cuenta como revisión.
