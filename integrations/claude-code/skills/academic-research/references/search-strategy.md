# Estrategia de búsqueda

## Construir consultas

Combina un bloque de fenómeno con uno de contexto; dentro de cada bloque, une con OR sinónimos, acrónimos, variantes ortográficas y términos especializados. Busca en título, abstract y palabras clave cuando la interfaz lo permita.

Cada plataforma tiene su sintaxis. Consulta su ayuda visible si dudas y no reutilices una cadena sin adaptarla. Comprueba en pantalla que la consulta y los filtros se interpretaron como esperabas.

Avanza por etapas, según el objetivo y sin intentar todas en una ejecución:

1. Exploración general.
2. Búsqueda especializada.
3. Antecedentes directos.
4. Trabajos relacionados.
5. Referencias y citas accesibles de los trabajos clave.
6. **Evidencia contradictoria:** incluye siempre al menos una consulta que pueda desmentir la propuesta o mostrar que ya está resuelta.
7. Posibles brechas.

Reformula las consultas demasiado amplias o restrictivas y registra ambas versiones. El periodo admite excepciones para trabajos fundamentales anteriores: señálalas.

## Examinar

- El total que muestra el buscador no es lo que examinaste. Un registro cuenta como examinado solo si leíste su abstract o constataste que no lo tiene.
- Lee los metadatos en la exportación oficial o en la ficha del registro. Los listados suelen recortar autores.
- Avanza de página mientras aparezcan candidatos útiles y no se alcance el máximo.

## Entrada de la bitácora

La consulta se registra con `research.py session <dir> query`, y `session export` genera la bitácora en `exports/`. Si el proyecto lleva la suya a mano (`search-log.md`), añade también una entrada con su formato o con este:

```markdown
### B001 · AAAA-MM-DD · Plataforma

- **Institución y estado de acceso:**
- **Consulta exacta:** `...`
- **Campos y filtros:**
- **Resultados mostrados:**
- **Registros examinados:**
- **Seleccionados:** n (ids)
- **Excluidos:** n (motivos)
- **Duplicados:** n (ids conservados; posibles duplicados)
- **Incidencias:**
- **Pendientes:**
```

No anotes credenciales, URL de sesión ni nombres de usuario.
