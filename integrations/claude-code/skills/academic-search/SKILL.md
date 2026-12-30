---
name: academic-search
description: Busca publicaciones científicas en las bases de datos institucionales elegidas por el usuario, con Claude in Chrome, y las registra sin duplicados en la investigación.
argument-hint: "<tema> [Proyecto, Bases, Periodo, Máximo]"
disable-model-invocation: true
allowed-tools: Read(~/.claude/skills/**), Read(~/.config/pliego-research/config.yaml), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/records.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/research.py *), Bash(python3 ${CLAUDE_SKILL_DIR}/../academic-research/scripts/exchange.py *)
---

# Búsqueda académica

Solicitud: $ARGUMENTS

Referencias compartidas, en `${CLAUDE_SKILL_DIR}/../academic-research/references/`. Lee al empezar `workflow.md`, `academic-integrity.md`, `data.md` e `institutional-access.md`; `search-strategy.md` y `screening-criteria.md` antes del paso 3; `pliego-integration.md` en los pasos 2 y 5. Antes de usar Scopus, IEEE Xplore, ScienceDirect o SpringerLink, lee solo la guía de esa plataforma en `platforms/`.

## Argumentos

Texto libre o pares `Clave: valor`. Si solo hay nombres de bases, el tema es el del proyecto. Indispensables: proyecto, objetivo y bases. El resto tiene valores por defecto en la configuración.

## Procedimiento

1. **Acceso.** Abre el catálogo institucional, espera al usuario si hay que autenticarse y confirma las bases.
2. **Contexto.** Localiza la investigación, lee `research.py context` y `checkpoint get`, y crea la sesión con `session create`, con las bases que autorizó el usuario. Consulta la biblioteca de Pliego si está disponible.
3. **Consultas.** Diseña de 2 a 4 líneas de búsqueda, con al menos una que pueda contradecir la propuesta (`refutes: true`). Muestra parámetros y consultas en pocas líneas y continúa.
4. **Ejecución.** Por cada consulta y lote:
   1. Ejecútala, aplica los filtros y anota el total mostrado.
   2. Examina los registros, selecciona y clasifica.
   3. Obtén los metadatos de la exportación oficial, con `exchange.py convert`, o de la ficha del registro.
   4. Guarda con `records.py add --session <s> --query <q>`, con `--only` si vienen de una exportación, y resuelve los relacionados que indique: un preprint no es un duplicado de su versión publicada.
   5. Registra cada decisión con `screen save`: criterio, justificación, nivel de evidencia y pregunta.
   6. Registra la consulta con `session query` y, si Pliego lo permite, también allí. Si quedan páginas por ver, `done: false` y `last_record`.
   7. Guarda un checkpoint. Si la plataforma falla o pide intervención, anótalo en `blocks` y sigue con otra base autorizada.
5. **Entrega.** Propón las referencias en Pliego o indica cómo importar el BibTeX.
6. **Cierre.** Ejecuta `records.py check`, `session export` y `screen export`, cierra o pausa la sesión, guarda el checkpoint, actualiza `progress.md` e informa.

Detente al alcanzar el máximo de candidatos únicos. No descargues PDF salvo petición expresa: indica cuáles conviene que el usuario guarde en la carpeta de textos completos.

## Resultado

Consultas por plataforma con resultados mostrados, examinados, seleccionados y duplicados; distribución por relevancia; trabajos principales y los que contradicen la propuesta; estado de acceso; incidencias; textos completos recomendados y siguiente búsqueda.

## Validación

- Cada consulta ejecutada está en la sesión, con lo que mostró el buscador y lo examinado por separado.
- `records.py check` termina sin errores.
- Ningún registro contiene URL del proxy ni datos de sesión.
