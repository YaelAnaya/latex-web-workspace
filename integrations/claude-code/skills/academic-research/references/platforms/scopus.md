# Scopus

Índice de resúmenes y citas: no aloja textos completos. Operadores de proximidad y campo comprobados en la documentación de Elsevier el 2026-12-28; lo demás es orientativo: confírmalo en pantalla.

- **Entrada:** enlace «SCOPUS» del catálogo. La dirección pública pide autenticación. Usa *Advanced document search*.
- **Campos:** `TITLE-ABS-KEY(...)` busca en título, resumen y palabras clave. Otros: `TITLE`, `ABS`, `AUTHKEY`, `DOI`, `REFEID`, `PUBYEAR > 2017`, `DOCTYPE(ar)` o `DOCTYPE(cp)`, `LANGUAGE(english)`.
- **Operadores:** `AND`, `OR`, `AND NOT` (al final). Proximidad: `W/n` sin orden y `PRE/n` con orden; dentro de ella no admite `AND` ni `AND NOT`.
- **Frases:** `"heart attack"` es aproximada (plurales, puntuación); `{heart attack}` es exacta. Comodines: `*` y `?`.
- **Filtros:** ponlos en la consulta (`PUBYEAR`, `DOCTYPE`) para que la cadena registrada sea reproducible. Si usas *Refine search*, copia la cadena final que muestra Scopus.
- **Exportar:** selecciona los registros → *Export* → BibTeX, RIS o CSV, con *Citation information*, DOI y palabras clave. Si pide iniciar sesión con una cuenta personal, detente y pregunta.
- **URL que se guarda:** `https://www.scopus.com/record/display.uri?eid=...` sin más parámetros o, mejor, `https://doi.org/<DOI>`.

Ejemplo: `TITLE-ABS-KEY(("term a" OR "term b") AND (context*)) AND PUBYEAR > 2017`
