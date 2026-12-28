---
name: academic-search
description: Busca publicaciones científicas en las bases de datos institucionales elegidas por el usuario, con Claude in Chrome, y las registra sin duplicados en la investigación.
argument-hint: "<tema> [Proyecto, Bases, Periodo, Máximo]"
disable-model-invocation: true
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/records.py *)
---

# Búsqueda académica

Solicitud: $ARGUMENTS

Referencias compartidas, en `${CLAUDE_SKILL_DIR}/../academic-research/references/`. Lee al empezar `workflow.md`, `academic-integrity.md` e `institutional-access.md`; `search-strategy.md` y `screening-criteria.md` antes del paso 3; `pliego-integration.md` en los pasos 2 y 5.

## Argumentos

Texto libre o pares `Clave: valor`. Si solo hay nombres de bases, el tema es el del proyecto. Indispensables: proyecto, objetivo y bases. El resto tiene valores por defecto en la configuración.

## Procedimiento

1. **Acceso.** Abre el catálogo institucional, espera al usuario si hay que autenticarse y confirma las bases.
2. **Contexto.** Localiza la investigación, lee su contexto, `progress.md`, `search-log.md` y los registros existentes. Consulta la biblioteca de Pliego si está disponible.
3. **Consultas.** Diseña de 2 a 4 líneas de búsqueda, con al menos una que pueda contradecir la propuesta. Muestra parámetros y consultas en pocas líneas y continúa.
4. **Ejecución.** Por cada consulta y lote:
   1. Ejecútala, aplica los filtros y anota el total mostrado.
   2. Examina los registros, selecciona y clasifica.
   3. Obtén los metadatos de la exportación oficial o de la ficha del registro.
   4. Guarda con `records.py add` y revisa los duplicados y posibles duplicados que indique.
   5. Añade la entrada a `search-log.md` y, si Pliego lo permite, regístrala también allí.
5. **Entrega.** Propón las referencias en Pliego o indica cómo importar el BibTeX.
6. **Cierre.** Ejecuta `records.py check`, actualiza `progress.md` e informa.

Detente al alcanzar el máximo de candidatos únicos. No descargues PDF salvo petición expresa: indica cuáles conviene que el usuario guarde en la carpeta de textos completos.

## Resultado

Consultas por plataforma con resultados mostrados, examinados, seleccionados y duplicados; distribución por relevancia; trabajos principales y los que contradicen la propuesta; estado de acceso; incidencias; textos completos recomendados y siguiente búsqueda.

## Validación

- Cada consulta ejecutada tiene su entrada en la bitácora.
- `records.py check` termina sin errores.
- Ningún registro contiene URL del proxy ni datos de sesión.
