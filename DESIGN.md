# DESIGN

theindiebrand.es es un índice de producto sobrio: neutros cálidos, tipografía grotesca, filas en lugar de tarjetas y capturas reales cuando existen. Documentado desde lo construido (pasada de pulido, diciembre de 2026). Sustituye al concepto anterior de "fichero de catálogo" (cartulina, sellos, Courier Prime), que se retiró.

## Color (src/styles/global.css)

Claro y oscuro siguen a `prefers-color-scheme`; no hay selector manual.

| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `bg` | #f7f6f2 | #121110 | Fondo |
| `surface` | #efede7 | #1b1a18 | Pie, hover de botón secundario, avatar vacío |
| `fg` | #17160f | #edebe6 | Texto |
| `muted` | #5c5950 | #a29f97 | Texto secundario (6,5:1 y 7,1:1 sobre `bg`) |
| `line` | #dfdbd1 | #2e2c29 | Filetes y bordes |
| `accent` | #b3341a | #ff7a52 | Bermellón, único acento: punto de "Activo", foco, página actual del menú, hover de flechas y del botón principal |
| `brand` | #604638 | #c8a690 | Marrón de la marca: solo la taza del logo. En oscuro, más claro para que se distinga del fondo |

## Tipografía

- **Schibsted Grotesk** 400–700 (una sola familia variable, servida desde la propia web con `@fontsource-variable/schibsted-grotesk`; un único woff2 latino de unos 47 KB, precargado). Titulares con la utilidad `display`: 600, interletrado -0.025em, interlineado 1.05.
- Monoespaciada **del sistema** (`--font-mono`, utilidad `addr`) solo para dominios, rutas, comandos y periodos. No se descarga ninguna fuente mono.

## Utilidades (global.css)

- `wrap`: ancho de página, 80rem con 2rem de margen (1.25rem bajo 640px).
- `link`: enlace subrayado dentro de texto.
- `row-link` + `row-title` + `row-arrow`: fila o enlace de acción; con puntero fino, el título se subraya y la flecha avanza 2px y pasa a bermellón. En táctil no hay hover.
- `shot`: marco de captura (borde fino, radio 8px, fondo oscuro mientras carga).

## Componentes (src/components)

- `layout/`: menú, pie, logo, cabecera de página y secciones.
- `ui/`: piezas básicas (botones, iconos, enlaces, estado, capturas, código, filas).
- `content/`: funciones, pasos, listas y tablas.
- `project/`: lo propio de las fichas (enlaces, índice, fuentes).
- `home/` y `ether/`: lo que solo usa esa página. Si otra lo necesita, pasa a una carpeta común.

- `PageHeader`: titular (`lg` o `md`), entradilla opcional, acciones en el slot por defecto y slot `before` (por ejemplo, el estado de Amaya o "Error 404").
- `DiscountField`: código de descuento con botón Aplicar; el comportamiento está en `src/lib/discount.ts`. Si se paga con un código escrito sin aplicar, primero se aplica y enseña el precio.
- `Section`: filete fino y título `h2`; con `side`, título en columna lateral desde `lg`; `size="lg"` pone el título grande (`display`), para la portada, y con `side` reparte 2/5 para el título y 3/5 para el contenido. `lede` opcional; sin `side` va a la derecha del título.
- Estructura: en escritorio el contenido se reparte a lo ancho, no en una sola columna. `Features`, `Steps` e `Items` van en rejilla de 3 (4 si son justo cuatro); `DataTable` pone las filas en 2 o 3 columnas (`columns`); con `Pair`, dos secciones cortas van lado a lado. Por debajo de `lg` se reduce a dos o una columna. Solo los textos legales quedan en columna de lectura.
- `Button`: con `href` pinta un `<a>`; sin `href`, un `<button type="button">` para acciones en la página (Reintentar) que acepta atributos `data-*` y muestra `aria-disabled` como cursor de espera y opacidad. Variantes `primary` (tinta, bermellón al pasar) y `ghost` (borde). Alto 44px. `external` añade la flecha y el aviso de pestaña nueva.
- `TextLink`: enlace de acción suelto (nombre + flecha), con icono opcional y variante `muted`. Si es externo, abre pestaña nueva.
- `Row`: fila enlazada de una lista: nombre (`h3`/`h4` o texto), tipo, descripción opcional y, a la derecha, dirección (`addr`, recortada con puntos suspensivos si no cabe) o estado. Sin descripción queda en una línea. Con `card`, todo apilado, para rejillas.
- `Status`: punto + texto, nunca solo color. Activo: punto bermellón lleno. En desarrollo: anillo. Pausado: guion gris. `label` cambia el texto (los encabezados de grupo de la portada usan "Activos", "En desarrollo", "Pausados").
- `Shot`: captura real con `<Picture>` (AVIF con respaldo WebP, `width`/`height` siempre presentes). Con `href` enlaza (oculto al tabulador y a lectores, porque repite el enlace de texto de al lado).
- Los textos van en el HTML de cada página. Para lo repetido hay componentes que reciben el texto dentro: `Source`, `ProjectLink`, `TocLink`, `TableGroup` y `TableRow`, `Definition`, `Fact`, `ProjectItem`, `Relation`, `FooterLink`, `NavLink`.
- `Sources`: "Fuentes de esta página": lista de enlaces a de dónde sale lo contado; una fuente sin enlace es un testimonio (por ejemplo, ether).
- `NewTab`: texto solo para lectores de pantalla, " (se abre en una pestaña nueva)". Lo usan todos los enlaces externos (Button, TextLink, Row, Footer, Topbar, Sources).
- `TimelineItem`: formación o experiencia; periodo a la izquierda, título, lugar y detalles a la derecha.
- `CodeBlock`: Shiki en el servidor (`github-light-high-contrast` / `github-dark-high-contrast`), cabecera con nombre de archivo y botón Copiar que solo aparece con JS (icono que pasa a visto, texto "Copiado" 1,8 s, aviso `aria-live`). El botón mide 44px en móvil y con puntero grueso.
- `PlanLogo`: logo de un plan en un cuadrado con borde, o la inicial de su nombre si no tiene. Lo pinta `src/lib/plan-logo.ts`.
- `Topbar`: Qué es, Proyectos, Planes, ether, GitHub, Perfil. La página actual lleva `aria-current="page"`, peso medio y subrayado bermellón de 2px; en el menú móvil, además, "Estás aquí" en lugar de la flecha. Bajo 640px y con JS, menú desplegable (`aria-expanded`, Esc devuelve el foco al botón, se cierra al pulsar fuera, al elegir un enlace o al salir el foco). Sin JS, los enlaces se muestran en línea.
- `Footer`: logo, una línea, columnas "Proyectos" (en el orden de la portada) y "Enlaces". Los canales `null` de `src/data/site.ts` (correo) no se pintan. Enlaces de 44px en móvil y con puntero grueso.
- `Mark` / `Logo`: la taza con la T de The Indie Brand, en el marrón de la marca (`brand`). En `favicon.svg`, `favicon.ico` y `apple-touch-icon.png`, taza blanca sobre un cuadrado marrón; `og.png` es el banner de la marca (taza y nombre en blanco sobre marrón). Originales en `src/assets/brand/` (`taza.svg` es el vector limpio).

## Páginas

- **Portada** (`pages/index.astro`). Cabecera: `h1` "Bots, herramientas y un lenguaje para Discord", entradilla de una frase, dos botones ("Ver los proyectos" y "Unirme al Discord") e a la derecha, índice de todos los proyectos (icono, nombre y estado; lleva a su ficha o a su página interna, nunca a webs que no existen). Después, con títulos de sección grandes (`Section size="lg"`): "Proyectos", agrupados por estado (Activos, En desarrollo, Pausados); los activos, dos por fila; debajo, en una fila de tres, los que están en desarrollo y los pausados. Cada proyecto lleva la captura (o su icono, si no tiene) encima, nombre, tipo, descripción, enlace "Ficha de X" y dirección propia; la captura también enlaza a la ficha (fuera del tabulador; crece un 2 % al pasar el ratón). Luego "Servidor de Discord" (título a la izquierda y tarjeta, más ancha, a la derecha), "Cómo encajan los proyectos" y "Sobre la marca" (`#sobre`, adonde lleva "Qué es" del menú y del pie): historia, licencias y la lista de quién la hace, desde cuándo y dónde está el código.
- **Ficha de proyecto** (`pages/<id>/index.astro` sobre `layouts/ProjectPage.astro`; hoy: spagency, ubfb, dischord, nagatoro, serlink, spaceflighter). Cada página lleva sus propios textos; `src/lib/projects.ts` solo guarda lo que comparten varias (nombre, tipo, estado, icono, web y captura). Ruta "← Proyectos", tipo, estado y etapa, titular, entradilla, dos acciones (hueco `actions`) y, al lado, la captura si la hay; "Qué es", datos (para quién, estado, licencia, dirección) e índice "En esta página", en tres columnas; funciones en rejilla de filetes, bloques (`Steps`, `DataTable` con agrupación y que en móvil pasa a lista apilada, `CodeBlock`, `Items`), enlaces con icono y nota, fuentes y, al lado, otros proyectos.
- **/amaya**: página propia mientras no haya versión pública: qué es, dónde se ve ya (el panel de DisChord Code Studio), fuentes y proyectos activos.
- **/ether**: portfolio personal. Tres destacados en columnas (con enlace a su ficha), más trabajos en rejilla, "Sobre mí" con habilidades, formación y experiencia. No se publican datos personales más allá de esto.
- **/docs**: índice fijo a la izquierda; desde `xl`, el texto y su código van lado a lado.
- **/gift/<código>** (`noindex`, con Open Graph para que el enlace tenga vista previa): una escena a todo el ancho, texto a la izquierda y caja a la derecha. Es la única página con colores propios, iguales en claro y oscuro: `.escena` redefine los tokens y `data-epoca` elige paleta, partículas y decorado (Navidad, Año Nuevo, invierno, San Valentín, primavera, verano, Halloween, otoño). Al abrir, la tapa sale volando, sube la taza de la marca y hay un estallido. Las partículas van más tenues detrás del texto y se pueden parar. Al compartir el enlace sale un cartel de la época (`src/assets/gift`, 1200 × 630): la misma escena, «Tienes un regalo» y la marca en pequeño, sin decir qué hay dentro.
- **/niveles**: cómo se gana XP y los 30 niveles agrupados por insignia, en cuatro columnas. Las insignias son SVG de `src/lib/badges.ts`, publicadas en `/insignias/<id>.svg` y `.png`; cuanto más alta, más trabajada la forma: círculo, hexágono, escudo, sello.
- **/planes**: estática; pide los planes a `/api/tbc/plans` y los pone en rejilla de tres con filete arriba: logo, nombre, servicio, descripción, precio en TBC y euros, y botón a `/suscribirse`. Debajo, cómo funcionan. Estados: cargando, sin planes y error.
- **/suscribirse** (`noindex`): estática, con `?plan=<id>`. Enseña servicio, plan, precio y condiciones, y un solo botón según el caso: entrar, comprar TBC, suscribirse o ver las suscripciones. Estas se gestionan en /perfil.
- **/perfil** (`noindex`): estática; un script pide `/api/me` una vez y enseña uno de cuatro estados: cargando (el aviso aparece solo si tarda más de 400 ms), sin sesión (botón "Iniciar sesión con Discord" → `/login`), error (botón Reintentar, que muestra "Reintentando…" mientras espera y deja el foco en su sitio) y con sesión (avatar o inicial, nombre, TBC, ID de Discord, fecha de alta y "Cerrar sesión" → `/logout`). El contenedor reserva altura para que el pie no salte, el estado nuevo entra con un fundido de 160 ms y los cambios se anuncian por `aria-live`. Sin JS, un aviso y el botón de iniciar sesión. Todo lo que llega de la API se pinta con `textContent`. Con sesión, arriba nombre e insignia con el progreso del nivel; saldo y suscripciones van a la izquierda y a la derecha "Comprar TBC" (filas con botones de opción, no tarjetas; el botón dice lo que se paga); debajo, "Movimientos" en dos columnas; cada bloque aparece solo si la compra está activa o si hay movimientos.
- **404**: "Esta página no existe", explicación corta y vuelta a los proyectos.

## Capturas

`src/assets/projects/*.png` (1040×640 CSS en modo oscuro, algunas a 2x), importadas en `src/lib/projects.ts` (el texto alternativo va en la página del proyecto, `screenshotAlt`) y servidas con `Shot`: portada 520/780/1040 px, ficha 640/960/1280 px (esta con `eager`, porque está en el primer pantallazo). Solo capturas reales sin datos personales, cifras sin fuente ni testimonios.

## Movimiento

`--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`. Botones: `scale(0.97)` al pulsar. Filas y enlaces de acción: subrayado y flecha (150–200 ms). Hover solo con `hover: hover` y `pointer: fine`. Menú: entra en 200–220 ms, sale en 140 ms. Copiar: el icono cambia con escala y opacidad. /perfil: fundido de 160 ms entre estados. Con `prefers-reduced-motion: reduce` solo cambian colores y opacidad, sin animaciones.

## Accesibilidad

Enlace "Saltar al contenido"; foco visible (2px bermellón con separación); estados y página actual nunca solo por color; objetivos de 44px en móvil y con puntero grueso (24px mínimo en escritorio con ratón); tablas con región desplazable y nombre; todos los enlaces externos avisan de la pestaña nueva.

## SEO

- `Base` recibe `title`, `description` (se recorta a 158 caracteres con `metaDescription` de `src/lib/seo.ts`: frases enteras, o por palabra con "…" si así queda por debajo de 110), `image` (imagen para compartir; sin ella, `/og.png`), `ogType` (`profile` en /ether) y `schema` (nodos schema.org que se publican en un único JSON-LD `@graph`). Con `noindex` (/perfil y 404) no hay canonical, Open Graph ni JSON-LD.
- Datos estructurados: portada con `Organization`, `WebSite` y `Person` (ether); fichas y /amaya con `SoftwareApplication` y `BreadcrumbList`; /ether con `Person` y `BreadcrumbList`. Solo datos ya publicados: sin valoraciones, precios ni cifras.
- Cada ficha lleva `seoTitle` y `seoDescription` propios: lo que buscaría alguien que no conoce el nombre, enteros (62 y 158 caracteres como mucho). El texto visible va aparte, en `lede`.
- Las páginas indexables piden vista previa grande de la imagen (`max-image-preview:large`). /ether es además `ProfilePage`.
- Las fichas con captura la usan como imagen para compartir (JPG de 1200 px generado en el build).
- `sitemap.xml` se genera en `src/pages/sitemap.xml.ts` (portada, fichas, /amaya, /ether, /planes, /niveles y /docs). `public/robots.txt` bloquea `/api/` (menos `/api/tbc/plans`, que pinta /planes), `/login` y `/logout`; /perfil no se bloquea para que se lea su `noindex`.
- Los enlaces internos van a la URL canónica, con "/" final (`/ubfb/`, `/ether/`), para no pasar por la redirección 301.
