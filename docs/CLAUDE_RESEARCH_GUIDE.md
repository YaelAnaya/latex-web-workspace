# Guía: investigar con Claude Code, Chrome y Pliego

Claude busca en las bases de tu universidad con tu navegador, anota lo que busca y deja las
referencias en la bandeja de Pliego. Tú inicias sesión, eliges las bases y decides qué entra en la
biblioteca. Diseño: [RESEARCH.md](RESEARCH.md).

## Preparación (una vez)

1. Instala o actualiza las skills: `python3 integrations/claude-code/install.py`
   ([detalles](../integrations/claude-code/README.md)).
2. Registra el servidor MCP de tu proyecto. En **Ajustes → Agentes (MCP)** elige el proyecto, marca
   «Registrar investigaciones» y «Proponer referencias», y copia el comando. Por ejemplo:

   ```bash
   claude mcp add --scope user pliego-tesis -- /ruta/.venv/bin/latexws-mcp \
     --project tesis --allow-research --allow-library-proposals
   ```

   Con el entorno de desarrollo, añade `--base-url http://127.0.0.1:8000`.

3. Comprueba que todo funciona: `/research-doctor`. Con `READY_WITH_FALLBACK` puedes empezar; te dice
   qué se hará de otra manera.

## Buscar

1. Abre Pliego y arranca Claude con `claude --chrome`.
2. Pide la búsqueda:

   ```text
   /academic-search
   Proyecto: tesis
   Bases: Scopus, IEEE Xplore
   Tema: compresión de modelos para dispositivos de bajo consumo
   Periodo: 2019-actualidad
   Máximo: 15
   ```

3. Cuando Claude abra el acceso institucional, inicia sesión tú en Chrome y dile que continúe.

Sin MCP, o si está en solo lectura, Claude genera `bibliography/import.bib`: impórtalo en
**Biblioteca → Importar**.

## Revisar

En **Biblioteca → Propuestas**:

- Elige la sesión para ver las consultas y los totales.
- Abre la publicación original y comprueba los datos, sobre todo si pone «Metadatos sin comprobar».
  Puedes corregir el BibTeX.
- **Añadir a la biblioteca** la incorpora. Con la casilla marcada, también la usa en el proyecto y
  actualiza `pliego.bib`.
- Si el artículo ya está, o hay otro con el mismo título (un preprint, por ejemplo), elige entre
  conservar el existente, actualizarlo o añadir otro.
- **Descartar** admite un motivo. Claude lo lee y no vuelve a proponer ese artículo.

Después, cita desde el editor como siempre.

## Leer y comparar

- En la biblioteca, el PDF de cada referencia se abre en el lector. Selecciona texto para resaltarlo y
  escribe tu nota. Las notas se conservan aunque el PDF temporal caduque.
- En la página **Investigación** del proyecto están la matriz comparativa, las lecturas, las brechas y
  las búsquedas. Claude las propone y tú decides, después de comprobar la cita en el artículo.
- Una brecha solo se puede aceptar si alguna búsqueda intentó refutarla y ya comprobaste su evidencia.
- La matriz se exporta a CSV o Markdown, con lo que falta por comprobar marcado.
- En el editor, pasa el puntero sobre una cita para ver el artículo, tus notas y su evidencia.

## Continuar otro día

Pide `/academic-research continuar tesis`. Claude lee las sesiones y las propuestas anteriores, y
no repite lo que ya buscó.

## Qué no hace

- No lee contraseñas, cookies ni sesiones, ni resuelve CAPTCHA o MFA.
- No acepta sus propias propuestas ni escribe en `pliego.bib`.
- No descarga artículos en masa. Las condiciones de cada base siguen vigentes: algunas restringen el
  uso de su contenido con sistemas de IA.

## Prueba manual pendiente

Depende de tu cuenta, así que no está automatizada. Usa un proyecto de prueba y un máximo de 3.

1. La sesión aparece en Propuestas con la consulta exacta y el total que mostraba la plataforma.
2. Los enlaces llevan a la página pública del artículo, no al proxy de la universidad.
3. Una aceptada aparece en `pliego.bib` y compila al citarla; una descartada no vuelve a proponerse.
4. Tras cerrar todo y reabrirlo, Claude continúa sin repetir la búsqueda.
