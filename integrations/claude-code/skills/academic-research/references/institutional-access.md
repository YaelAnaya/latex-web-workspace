# Acceso institucional con Claude in Chrome

La institución y la URL del catálogo están en `institution` de `~/.config/pliego-research/config.yaml`. Por defecto: UABC, `https://bibliotecas.uabc.mx/bases-de-datos/`.

## 1. Comprobar la integración

Carga las herramientas `mcp__claude-in-chrome__*` y pide el contexto de pestañas. Si no están disponibles, indica al usuario que ejecute `/chrome` o que inicie con `claude --chrome`, y detente.

No la sustituyas por WebSearch, WebFetch, Playwright, Selenium, Puppeteer, API de terceros, peticiones HTTP directas ni otro navegador, aunque parezca más rápido. Si el usuario lo prefiere, puede exportar los resultados a mano (sección 6).

## 2. Abrir el catálogo

1. Si el grupo de Claude ya tiene una pestaña con el catálogo, reutilízala.
2. Si no, abre tú el catálogo: pide el contexto creando el grupo si está vacío (Chrome abre una ventana propia) o crea una pestaña en el grupo existente. No pidas al usuario que lo haga.
3. Espera a que cargue e inspecciona la página actual por su significado (textos, enlaces, encabezados), sin selectores fijos ni suposiciones sobre su estructura.
4. Identifica bases, categorías, enlaces institucionales, acceso remoto y señales de autenticación.

El catálogo puede mostrar avisos emergentes que se tragan el primer clic: ciérralos y repite. También puede nombrar una base por su editorial ("Institute of Electrical and Electronics Engineers" es IEEE Xplore) o repetirla. Si hay varios enlaces, usa el de acceso remoto, no el informativo.

## 3. Elegir las bases

Si el usuario ya las indicó, no preguntes. Si no, muestra las que hayas visto en el catálogo, con selección múltiple y opción de escribir otras. Destaca, si aparecen: Scopus, IEEE Xplore, ScienceDirect, SpringerLink, ACM Digital Library, Web of Science, Wiley, EBSCO y ProQuest.

No afirmes que una base está suscrita sin comprobarlo. No uses una base que el usuario no haya elegido, aunque su pestaña esté abierta. La autorización vale para la sesión en curso.

Entra en cada base por su enlace del catálogo. No lo cambies por la dirección pública: el acceso institucional suele depender de un proxy y se perdería.

## 4. Autenticación: solo el usuario

Puede aparecer en el catálogo o en cada base, y las sesiones no siempre se comparten. Que un enlace del catálogo lleve a una página de acceso remoto significa que no hay sesión, no que falte la suscripción. Ante un inicio de sesión, MFA, CAPTCHA o verificación:

1. Deja de interactuar con esa pestaña y mantenla abierta.
2. Di: "He abierto el acceso institucional de <institución>. Completa el inicio de sesión directamente en Chrome. Cuando hayas terminado, indícame que continúe."
3. Espera su confirmación. Después comprueba el estado visible de la página.

Mientras tanto no leas ni captures la pantalla, no rellenes campos y no pidas contraseñas. En ningún momento inspecciones cookies, tokens, almacenamiento ni gestores de contraseñas.

Si la sesión ya está activa, continúa. Si solo falla una base, anótala en `blocks` del checkpoint y sigue con las demás autorizadas.

## 5. Pestañas y estado

Mantén una pestaña para el catálogo y una por base. Reutiliza la de resultados: no abras una por artículo. No cierres las que abrió el usuario; cierra al terminar las que abriste tú y ya no hagan falta. Un solo agente controla el navegador.

Clasifica cada base: `Available`, `Authentication required`, `Institutional access confirmed`, `Search available`, `Restricted access`, `Unavailable` o `Unknown`. Usa `Institutional access confirmed` solo con una señal visible, como "Access provided by <institución>". Poder buscar no implica acceso al texto completo.

En los registros guarda la URL pública y permanente del artículo, nunca la del proxy ni redirecciones con parámetros de sesión.

## 6. Condiciones de uso

Las licencias pueden limitar la automatización o el uso del contenido con sistemas de IA, y la sesión institucional no exime de ellas. La primera vez que se use una plataforma en un proyecto, avísalo en una frase; decide el usuario. De IEEE consta en Pliego (ADR-0011) que sus condiciones exigen consentimiento escrito previo para usar su contenido como fuente de un sistema de IA.

No hagas extracción masiva ni descargas en serie, y no eludas límites. Usa el ritmo de una persona y prefiere la exportación oficial.

Si la plataforma figura en `browser.manual_export` de la configuración, restringe la automatización o el usuario lo prefiere: entrégale la consulta exacta, pídele que la ejecute y guarde la exportación (BibTeX, RIS o CSV) en `searches/`, y continúa desde ese archivo con `exchange.py convert`.
