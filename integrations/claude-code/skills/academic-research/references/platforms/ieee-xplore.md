# IEEE Xplore

Operadores, precedencia y comodines comprobados en la ayuda de IEEE Xplore el 2026-12-28; lo demás es orientativo: confírmalo en pantalla.

- **Entrada:** en el catálogo de la UABC aparece como «Institute of Electrical and Electronics Engineers IEEE». El acceso institucional se reconoce por *Access provided by*. Buscar y ver resúmenes es público: eso no demuestra el acceso al texto completo.
- **Dónde:** *Advanced Search → Command Search* para consultas con campos.
- **Campos:** `"All Metadata":x` (el valor por defecto; no incluye el texto completo), `"Document Title":x`, `"Abstract":x`, `"Author Keywords":x`, `"Index Terms":x`.
- **Operadores, en mayúsculas:** `AND`, `OR`, `NOT`, `NEAR/n` (sin orden) y `ONEAR/n` (con orden). `NEAR` y `ONEAR` solo funcionan en la búsqueda global y en *Command Search*. Precedencia: proximidad, `NOT`, `AND`, `OR`; usa paréntesis.
- **Comodines:** `*`, con al menos 3 caracteres antes, y hasta 10 por búsqueda. No funcionan bien dentro de comillas: comprueba el total.
- **Filtros:** *Year*, *Content Type* (Conferences, Journals, Early Access). Anótalos: no quedan en la cadena.
- **Exportar:** selecciona los registros → *Export* → *Citations* (BibTeX o RIS) o *Search Results* (CSV). El BibTeX incluye el resumen; `exchange.py` lo descarta.
- **URL que se guarda:** `https://ieeexplore.ieee.org/document/<número>/`.
- **Condiciones:** según el ADR-0011 de Pliego, IEEE exige consentimiento escrito previo para usar su contenido como fuente de un sistema de IA. Avísalo antes de la primera consulta de cada proyecto y deja que el usuario decida; la alternativa es que exporte él.

Ejemplo: `("Document Title":"term a" OR "Abstract":"term a") AND ("All Metadata":context)`
