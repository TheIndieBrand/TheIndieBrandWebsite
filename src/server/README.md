# Servidor web (Bun)

`src/server/index.ts` sirve la web estática de Astro (`dist/`) y una API pequeña con `Bun.serve`, sin Express ni otras dependencias en tiempo de ejecución salvo Drizzle, que solo se carga en la primera petición que usa la base de datos.

| Módulo | Qué hace |
| --- | --- |
| `config.ts` | Lee las variables de entorno. |
| `http.ts` | Respuestas JSON y comprobaciones comunes. |
| `app.ts` | Rutas: `/api/*`, `/login`, `/logout` y estáticos. Cabeceras de seguridad. |
| `static.ts` | Ficheros de `dist/` en streaming, `.html` implícito, `/x` → `/x/`, ETag/304, Range (lo resuelve Bun), `.br`/`.gz` precomprimidos. Rechaza path traversal, ficheros ocultos, segmentos vacíos (`//x`, que darían una redirección a otro host) y enlaces simbólicos que salgan de `dist/`. |
| `headers.ts` | Cabeceras de seguridad y CSP (hashes de los scripts en línea, de `dist/.csp.json`). Si el manifiesto falta, no es válido o no incluye una página, cae a `'unsafe-inline'` y lo avisa en el registro. |
| `auth.ts` | `/api/me`: valida la cookie `session`, la reenvía a `${LOGIN_URL}/me` y da de alta al usuario. Caché de identidades (60 s), caché de rechazos (10 s), una consulta por token a la vez y 32 como mucho en total. |
| `db/` | Esquema de Drizzle y cliente PostgreSQL nativo de Bun (`drizzle-orm/bun-sql`). |
| `bot.ts` | Avisos por mensaje directo de Discord. Ver «Avisos por Discord». |
| `stripe/` | Compra de TBC. Ver «Compra de TBC con Stripe». |
| `tbc/` | API de TBC para servicios (`/api/tbc/*`) y contenido del panel `/admin`. Ver «TBC: API para servicios y panel». |

## Rutas

- `GET /api/health` → `{"ok":true}`
- `GET /api/me` → `{"id","name","avatarUrl","tbc","createdAt"}` · 401 sin sesión · 502 LoginServer caído o lento (3 s) · 503 base de datos no disponible, o más de 32 consultas al LoginServer en curso (con `Retry-After: 2`)
- `GET /api/download/amaya` → 302 a `AMAYA_DOWNLOAD_URL` o 404
- `GET /login` → 302 a `${LOGIN_URL}/login?redirect=${SITE_URL}/perfil`, o a `/suscribirse/?plan=<id>` con `/login?plan=<id>`
- `GET /logout` → olvida la identidad cacheada de esa cookie y 302 a `${LOGIN_URL}/logout?redirect=${SITE_URL}/`
- `/admin` y `/api/tbc/*`: ver «TBC: API para servicios y panel».
- El resto: ficheros de `dist/`, o `dist/404.html` con estado 404.

## Variables de entorno

Bun carga `.env` del directorio de trabajo. Copia `.env.example`.

| Variable | Por defecto | Notas |
| --- | --- | --- |
| `PORT` | `3000` | |
| `HOST` | (todas) | `127.0.0.1` en producción, detrás del proxy. |
| `SITE_URL` | `https://theindiebrand.es` | Origen de la web; se usa para volver tras el login. |
| `LOGIN_URL` | `https://login.theindiebrand.es` | Origen del LoginServer. |
| `DATABASE_URL` | (vacía) | Usuario `tib_web`. Sin ella la web funciona, `/api/me` y `/api/tbc/*` responden 503 y `/admin` no existe. Si PostgreSQL no está en la misma máquina, añade `?sslmode=verify-full` (Bun lo respeta: con `require`/`verify-full` no conecta sin TLS). |
| `AMAYA_DOWNLOAD_URL` | (vacía) | |
| `STRIPE_SECRET_KEY` | (vacía) | Sin ella no se puede comprar. `sk_test_…` solo con `SITE_URL` en http; `sk_live_…` solo en https. |
| `STRIPE_WEBHOOK_SECRET` | (vacía) | Firma de los avisos. Obligatoria con la clave real. |
| `DISCORD_BOT_TOKEN` | (vacía) | Bot que manda los avisos. Sin ella no se mandan. En producción se pone desde el PC con `bash scripts/bot-produccion.sh`, que lo guarda en el servidor por SSH. Con `SITE_URL` en http solo funciona con un Discord simulado (`DISCORD_BOT_API_URL`, lo pone `bun run local`). |
| `ADMIN_DISCORD_IDS` | (vacía) | Ids de Discord con acceso a `/admin`, separados por comas. Vacía: nadie entra. |

## Desplegar

```sh
bun install
bun run build              # astro build + scripts/postbuild.ts (CSP por hash y .br/.gz)
# a mano, cuando haya migraciones nuevas (nunca al arrancar), con el usuario dueño de las tablas:
DATABASE_URL=postgres://tib_owner:…@127.0.0.1:5432/theindiebrand bun run db:migrate
bun run start              # bun --smol src/server/index.ts
```

Unidad de systemd de ejemplo:

```ini
[Service]
WorkingDirectory=/srv/theindiebrand
ExecStart=/usr/local/bin/bun --smol src/server/index.ts
EnvironmentFile=/srv/theindiebrand/.env
Restart=on-failure
User=theindiebrand
MemoryHigh=96M
MemoryMax=128M
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
```

Delante va un proxy inverso (Caddy o nginx) con HTTPS y HSTS. Debe pasar la cabecera `Cookie` y el `Host`. Los `.br`/`.gz` ya vienen hechos, así que el proxy no necesita comprimir.

### Actualizar

`bun run build`, subir `dist src/server src/data/site.ts drizzle scripts package.json bun.lock`, `bun install --production --frozen-lockfile`, migrar si hay migraciones nuevas y reiniciar el servicio. `src/data/site.ts` hace falta: lo importa `discord.ts`.

### Proxy inverso

El servidor escucha en `PORT` en todas las interfaces: en producción pon `HOST=127.0.0.1`. Lo que corresponde al proxy y no al servidor:

- **HSTS**: `Strict-Transport-Security: max-age=31536000; includeSubDomains` (añade `preload` solo cuando todos los subdominios, `login.` incluido, vayan por HTTPS). El servidor no la pone porque no sabe si la conexión llegó cifrada.
- **Límite por IP** para `/api/*` (sobre todo `/api/me`, que consulta al LoginServer): el servidor no ve la IP real y `X-Forwarded-For` se puede falsificar. En nginx, `limit_req_zone $binary_remote_addr zone=api:10m rate=5r/s;` en `http {}` y `limit_req zone=api burst=20 nodelay;` en `location /api/`; en Caddy, el módulo `caddy-ratelimit` (no viene en el Caddy normal: hay que compilarlo con `xcaddy`). El límite global de 32 consultas en `auth.ts` solo evita que se acumulen.
- **Tamaños y tiempos**: cuerpo máximo pequeño (`request_body { max_size 64KB }` en Caddy, `client_max_body_size 64k` en nginx), cabeceras 16 KB y tiempos de lectura cortos. Bun ya corta cabeceras de más de 16 KB (431) y conexiones ociosas a los 30 s.
- **No reescribir** `Content-Security-Policy`, `Cache-Control` ni `Content-Encoding`, y no volver a comprimir.

Ejemplo de Caddyfile:

```caddy
theindiebrand.es {
	header Strict-Transport-Security "max-age=31536000; includeSubDomains"
	header -Server
	request_body {
		max_size 64KB
	}
	reverse_proxy 127.0.0.1:3000
}
```

## Memoria

Medido en local (Linux x64, Bun 1.4.5), RSS del proceso. Carga: 10 peticiones concurrentes, N peticiones a `/`, N a un CSS de `/_astro/` y N a `/dischord`.

| Servidor | En reposo | Tras 3×2000 | Pico 3×2000 | Tras 3×20 000 | Pico 3×20 000 |
| --- | --- | --- | --- | --- | --- |
| Express 5 (antes) | 50–52 MB | 66–71 MB | 84–88 MB | 77–79 MB | 99–103 MB |
| Bun.serve | 33–35 MB | 46–48 MB | 51–54 MB | 48–50 MB | 59–60 MB |
| Bun.serve `--smol` | 33–35 MB | 44–47 MB | 45–47 MB | 47 MB | 51 MB |

- Con `DATABASE_URL` definida, el reposo no cambia (33–35 MB): Drizzle y el pool solo se cargan en la primera petición a `/api/me`.
- Tras 2000 peticiones a `/api/me` con PostgreSQL: unos 55 MB, con un pico de 63–65 MB. Drizzle, el cliente SQL y las 2 conexiones suman unos 10 MB.
- `--smol` no cambia el reposo, pero baja el pico bajo carga entre un 10 y un 15 %. Por eso va en `start`.
- La precompresión no cuesta memoria (se sirve el fichero `.br` en streaming). `/` pasa de 33 KB a 6 KB con brotli y `/dischord/` de 72 KB a 10 KB.

Con `MemoryMax=128M` queda margen de sobra; si se ve presión, `MemoryHigh` hace que el kernel recupere memoria antes de matar el proceso.

## Pruebas

`bun test` levanta un LoginServer falso (`tests/helpers/fake-login.ts`) y un PostgreSQL desechable. Usa `initdb` si existe; si no, Docker con la imagen `postgres:15` ya descargada (`--pull never`, datos en tmpfs, `--rm`). También se puede usar `TEST_DATABASE_URL` apuntando a una base de datos vacía de pruebas. Al terminar, todo se para y se borra.

## Probar en local

`bun run local` compila la web y la arranca entera en `http://localhost:3000`: con un PostgreSQL en Docker (`tib-local-pg`, puerto 54329; conserva los datos en el volumen del mismo nombre, para empezar de cero `docker volume rm tib-local-pg`) y un LoginServer falso en el 3001. «Iniciar sesión» entra con un usuario de prueba que es administrador, así que `/admin` funciona. No usa tu `.env` para la base de datos ni el login. Las compras van con un pago simulado, salvo que el `.env` tenga una clave `sk_test_…`; la clave real no se usa nunca en local.

## Movimientos de TBC

`tbc_transactions` es el libro de movimientos: una fila por cada cambio de saldo, con `delta`, `balance_after`, `reason` y una `reference` opcional (única por usuario, para no aplicar dos veces lo mismo). Un trigger impide modificar o borrar filas; un error se corrige con un movimiento nuevo de signo contrario.

Los TBC solo se cambian con `applyTbc(discordId, delta, reason, reference?)` (`src/server/db/index.ts`): una transacción que bloquea la fila del usuario, rechaza dejar el saldo por debajo de 0, actualiza `users.tbc` y `users.updated_at` y añade el movimiento. Solo la llaman la API para servicios y el panel. Aplica las migraciones con `bun run db:migrate`.

Desde la migración 0003 cada movimiento guarda `actor`: `svc:<servicio>` o `admin:<id de Discord>`. Los anteriores quedan con `actor` vacío (el libro no admite `UPDATE`). Si llega una `reference` ya usada con otra cantidad, `applyTbc` lanza `conflict` en vez de tratarla como repetición.

## TBC: API para servicios y panel

Forma parte de la web: mismo servidor, misma base de datos y misma sesión.

| Módulo | Qué hace |
| --- | --- |
| `tbc/index.ts` | Une la API y el panel a `app.ts`. Comprueba que quien pide `/admin` es administrador y mete el contenido en la página de Astro. |
| `tbc/api.ts` | `/api/tbc/*`. |
| `tbc/admin.ts` | Rutas y acciones del panel. |
| `tbc/views.ts` | HTML de tablas, formularios y cabecera del panel. |
| `tbc/store.ts` | Consultas de servicios, claves, saldos y movimientos. |
| `tbc/logos.ts` | Logos de los planes: comprueba la imagen y da su dirección. |
| `tbc/keys.ts` | Claves: se guarda solo su SHA-256. |
| `src/pages/admin/index.astro` | La página del panel: cabecera, pie y estilos, con un hueco `data-admin-slot` para el contenido. |

### API para servicios

Cada servicio (Nagatoro, SP Agency…) se crea en el panel con sus permisos (leer, cobrar, abonar) y sus topes por movimiento, y recibe una clave `tibk_…` que se ve una sola vez. Se envía como `Authorization: Bearer tibk_…`.

| Ruta | Permiso | Respuesta |
| --- | --- | --- |
| `GET /api/tbc/users/:id` | leer | `{"id","balance"}`. Un usuario que no existe tiene saldo 0. |
| `POST /api/tbc/users/:id/charge` | cobrar | `{"id","balance","applied"}` |
| `GET /api/tbc/users/:id/level` | leer o sumar XP | `{"id","xp","level","name","badge":{"id","name","image"},"levelXp","nextXp"}` |
| `GET /api/tbc/badges` | cualquiera | `{"badges":[{"id","name","fromLevel","toLevel","image","svg"}]}` |
| `GET /api/tbc/badges/:id.png` y `.svg` | cualquiera | La imagen (PNG de 512 px o SVG). Se puede usar desde otras webs. |
| `POST /api/tbc/users/:id/xp` | sumar XP | Lo mismo, más `levelUp` y `applied`. Mismo cuerpo que un cobro. |
| `POST /api/tbc/users/:id/credit` | abonar | `{"id","balance","applied"}`. Da de alta al usuario si no existía. |
| `GET /api/tbc/me` | sesión del usuario | `{"balance","canBuy","movements":[{"delta","balanceAfter","reason","by","createdAt"}],"subscriptions":[…]}` (50 últimos; `by` es el servicio, `"ajuste"` o `"stripe"`; `canBuy` dice si la compra está activa) |

Cuerpo de `charge` y `credit` (JSON, 8 KB como mucho): `{"amount": 100, "reason": "pack de iconos", "reference": "pedido-123"}`.

- `amount`: entero mayor que 0. `reason`: de 1 a 64 caracteres. `reference`: obligatoria, de 1 a 80 caracteres (`A-Z a-z 0-9 . _ : -`).
- Repetir la misma `reference` con la misma cantidad no vuelve a cobrar: responde 200 con `"applied": false`. Con otra cantidad: **409**.
- La referencia se guarda como `svc:<servicio>:<reference>`, así que dos servicios pueden usar la misma sin chocar.
- Errores: 400 datos no válidos · 401 clave que no existe o está revocada · 402 saldo insuficiente (con `balance`) · 403 sin ese permiso o servicio desactivado · 405 método · 409 referencia usada con otra cantidad · 422 supera el tope del servicio.
- La API confía en que el servicio ya ha pedido confirmación al usuario antes de cobrar (por ejemplo, con un botón en el bot).

### Panel `/admin`

- Solo entran los ids de `ADMIN_DISCORD_IDS`, con la misma sesión de Discord de la web (hay que haber entrado antes en `/login`). A cualquier otro, con o sin sesión, se le da la 404 normal de la web, y lo mismo si el LoginServer está caído: no se delata que el panel existe. Tampoco aparece en `robots.txt` ni en el sitemap.
- Crear una clave dos veces (doble clic, reenviar el formulario) deja dos claves activas; las dos salen en la lista y se pueden revocar.
- El motivo de un ajuste lo ve el usuario en `/api/tbc/me`.
- Permite crear servicios, cambiar permisos y topes, desactivarlos y activarlos, crear y revocar claves, buscar usuarios, ver su saldo y movimientos, ajustar saldos con motivo y ver los últimos movimientos.
- Nada se borra. Los servicios se desactivan, las claves se revocan y los saldos se corrigen con un movimiento contrario, que queda como `admin:<tu id>`. Revocar, desactivar y ajustar piden marcar «Confirmo».
- Cada POST exige `Origin` igual a `SITE_URL` (y `Sec-Fetch-Site: same-origin` si el navegador lo envía): un formulario de otra web no puede usar la sesión del administrador. No depende del `SameSite` de la cookie, que pone el LoginServer.
- Un ajuste lleva una referencia aleatoria del formulario: un doble clic o recargar no lo aplica dos veces.
- Misma CSP que el resto de la web, `no-store` y `noindex`. Funciona con formularios normales; solo el botón de copiar y subir un logo usan JavaScript.

### nginx

`/admin` y la API van al mismo `proxy_pass` que el resto. Solo conviene darles su propio límite: la API por clave y no por IP, para que varios bots en la misma máquina no se frenen entre sí.

```nginx
# En http {}:
limit_req_zone $http_authorization zone=tbc_api:10m rate=20r/s;
limit_req_zone $binary_remote_addr zone=tbc_admin:10m rate=5r/s;

# En el server {} de theindiebrand.es (PUERTO: el PORT de la web):
location ^~ /api/tbc/ { limit_req zone=tbc_api burst=40 nodelay; client_max_body_size 16k; proxy_pass http://127.0.0.1:PUERTO; }
location ^~ /admin    { limit_req zone=tbc_admin burst=20 nodelay; client_max_body_size 64k; proxy_pass http://127.0.0.1:PUERTO; }
```

## Suscripciones

Mensuales y pagadas con TBC. Los planes se crean en `/admin`, dentro de cada servicio. El código está en `db/subscriptions.ts`.

| Ruta | Quién | Qué hace |
| --- | --- | --- |
| `GET /api/tbc/plans` | cualquiera | `{"plans":[{"id","name","description","price","service","logo"}]}`, solo los que están a la venta. Es lo que pinta `/planes`. |
| `GET /api/tbc/plans/:id` | cualquiera | Lo mismo de un solo plan. |
| `GET /api/tbc/plans/:id/logo` | cualquiera | Su logo, también si está retirado. Se puede usar desde otras webs. |
| `POST /api/tbc/me/subscriptions` | sesión | `{"plan","price"}`. Cobra el primer mes. `price` es el que vio el usuario: si ha cambiado, 409 y no cobra. |
| `POST /api/tbc/me/subscriptions/:id/cancel` y `/resume` | sesión | Cancelar y reanudar. |
| `GET /api/tbc/users/:id/subscription` | clave del servicio | `{"id","active","plan","status","until","cancelled"}`, solo de su propia suscripción. No pide ningún permiso. |

- El usuario se suscribe en `/suscribirse/?plan=<id>` y las ve en `/perfil`. `/login?plan=<id>` vuelve a esa página.
- Una suscripción viva por usuario y servicio. Para cambiar de plan hay que cancelar y esperar al final del mes.
- `index.ts` renueva al arrancar y cada 10 minutos. Cada mes se anota en el libro como `sub:<id>:<mes>`, así que no se cobra dos veces aunque haya dos servidores a la vez.
- Los meses se cuentan desde el primer día, en hora de Madrid: 31 de enero, 28 de febrero, 31 de marzo.
- Sin saldo: `past_due` 3 días (`GRACE_DAYS`), con servicio. Si entra saldo, se cobra y sigue desde el día original. Después, `paused`: sin servicio ni deuda, y solo la reanuda el usuario.
- Servidor caído más de 3 días tras una renovación: se pausa sin cobrar.
- Cambiar el precio de un plan o retirarlo no afecta a quien ya lo tiene. Con el servicio desactivado no se renueva.
- El logo se pone en la página del plan, en `/admin`. El navegador lo encoge a 256 px como mucho y el servidor acepta PNG, JPG o WebP de hasta 48 KB, mirando los bytes. Va en la base de datos porque cada despliegue cambia la carpeta entera.
- Terminar una suscripción desde el panel es inmediato y no devuelve TBC.

## Avisos por Discord

Mensajes directos cuando una suscripción no se renueva por falta de saldo, cuando se pausa y al subir de nivel. No hay proceso aparte ni conexión permanente con Discord: el mismo servidor mira una vez por minuto si hay algo pendiente y, si lo hay, llama a la API de Discord.

- El aviso se apunta en `notices` en la misma transacción que lo que cuenta, una vez por mes no renovado, pausa o nivel (`db/notices.ts`).
- Cada aviso lo coge un solo servidor. Si Discord pide esperar, se espera; si falla, se reintenta hasta 5 veces; a las 24 horas se descarta.
- Solo llega a quien comparte un servidor con el bot y admite mensajes directos. Si no, queda como `blocked` y no se insiste. Bloquear al bot es la forma de no recibirlos.
- El bot no necesita permisos ni intents: basta con que esté en el servidor de The Indie Brand.

## Regalos

Suscripciones que regala el administrador desde `/admin/regalos`. Código en `db/gifts.ts`; la página es `src/pages/gift/[...epoca].astro`.

- Tres formas: enlace para el primero que lo abra, enlace para un id de Discord concreto, o directo sin enlace. Duran para siempre (`period_end` nulo), unos meses desde que se abren, o hasta un día incluido (hora de Madrid; el enlace caduca con él).
- `/gift/<código>` sirve la página estática de la época (`/gift/navidad/`…), que solo cambia en la imagen para compartir (`src/assets/gift`). `GET /api/gift/:código` solo mira; abrirlo es un `POST` con sesión y `Origin`, para que la vista previa de Discord no lo gaste. No dice para quién es ni qué lleva antes de abrirlo. `/login?gift=<código>` vuelve a él.
- El código son 128 bits al azar. Se guarda tal cual para poder copiar el enlace otra vez desde el panel.
- Una suscripción regalada (`gift`) tiene precio 0 y no se cobra, renueva, cancela ni reanuda. El administrador la termina desde la página del usuario.
- Si ya tiene ese mismo plan, el regalo lo sustituye: si es por meses, se suman al tiempo que quedaba; si es hasta un día, ese día tiene que ser posterior. Al acabar no vuelve la suscripción de pago. Si tiene otro plan del mismo servicio, se rechaza y el regalo queda sin abrir.
- La decoración sale de la fecha en Madrid (`tbc/seasons.ts`). `/gift/?epoca=halloween` enseña una cualquiera.

## Códigos de descuento

Se crean en `/admin/descuentos`; código en `db/discounts.ts`. Porcentaje de 1 a 90 para comprar TBC, para suscripciones o para las dos cosas, con plan, meses rebajados, usos totales y último día opcionales. Un uso por persona. No se editan: se desactivan y se crea otro.

- `GET /api/tbc/discounts/:código` (con sesión; `?plan=` para una suscripción) dice cuánto rebaja. El precio lo calcula siempre el servidor.
- Suscripciones: `{"plan","price","code"}`. `price` sigue siendo el precio sin rebajar que vio el usuario.
- TBC: `{"pack":"5","code":"…"}`. El uso queda reservado 36 minutos mientras se paga (la página de Stripe caduca a los 31) y es definitivo al pagar. Empezar otro pago con el mismo código cierra el anterior. Un pago hecho siempre se abona. Mínimo 0,50 €, el de Stripe.

## Nivel de la comunidad

Niveles, nombres, insignias y curva en `tbc/levels.ts`; dibujos en `src/lib/badges.ts`. Pasar del nivel n al siguiente cuesta n × 100 XP. En la base de datos solo está la XP (`community`) y su libro (`xp_events`, de solo añadir): cambiar la curva cambia los niveles de todos.

- Cada TBC gastado suma 1 XP en la misma transacción del cobro (`charge` y suscripciones), salvo que el servicio mande `"xp": false`. Comprar TBC, los abonos y los ajustes no suman. Devolver un cobro con un abono no quita la XP: el administrador la corrige desde la página del usuario.
- Lo gastado antes de la migración 0006 no cuenta.

## Compra de TBC con Stripe

Los precios están en `stripe/packs.ts`, el único sitio donde cambiarlos: los usan `/perfil` y el servidor. La cantidad libre va a 100 TBC por euro; los packs cuestan lo mismo y traen TBC de regalo. No hacen falta productos ni precios creados en Stripe (`price_…`).

- `POST /api/stripe/checkout` con `{"pack":"5"}` o `{"euros":7}` y sesión: crea el pago y devuelve `{"url"}`. El importe lo calcula el servidor y exige `Origin` igual a `SITE_URL`.
- `GET /api/stripe/purchases/:id`: al volver del pago, pregunta a Stripe y abona si está pagado. Por eso en local funciona sin recibir avisos.
- `POST /api/stripe/webhook`: avisos firmados. En Stripe, crear un destino para `https://theindiebrand.es/api/stripe/webhook` con estos eventos y copiar su `whsec_…` propio (el de otro proyecto no sirve): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `refund.failed`, `charge.dispute.created`, `charge.dispute.closed`.
- Para activarla en producción, en el servidor: `sudo bash scripts/stripe-produccion.sh`. Pide las dos claves sin mostrarlas, las guarda y reinicia el servicio. Con `--apagar` las quita. Los términos deben llevar los datos del vendedor.
- Cada compra es una fila de `purchases` con la sesión como clave primaria, y se abona en la misma transacción: no se puede abonar dos veces.
- **Devoluciones:** se hacen desde el panel de Stripe. Se retira la parte proporcional de los TBC (regalo incluido). Una reclamación abierta o perdida los retira todos; si se gana, vuelven. El saldo no baja de 0: si el usuario ya se los gastó, se retira lo que quede y `/admin` muestra lo que falta. Lo pendiente no se cobra solo más adelante.
- La cuenta de Stripe la comparten otros proyectos: los pagos sin `metadata.app = theindiebrand-web` se ignoran.

La migración 0002 añade un trigger para `TRUNCATE` (también el que llega en cascada desde `TRUNCATE users CASCADE`) y marca los dos triggers `ENABLE ALWAYS`, para que `session_replication_role = replica` no los salte. El dueño de las tablas o un superusuario aún pueden desactivar o borrar el trigger: por eso la web no debe conectarse con ese usuario.

## Permisos de PostgreSQL

Dos usuarios: uno dueño del esquema, que solo usa `bun run db:migrate`, y otro para la web. El de la web puede cambiar saldos, pero no borrar nada ni modificar el libro de movimientos. Quien comprometiera la web podría mover TBC: es el precio de tenerlo todo en un solo servidor. Estos permisos están probados en `tests/auth-db.test.ts` y `tests/tbc.test.ts`, que recorre todo el panel y la API con ellos.

```sql
-- Como superusuario, una vez:
CREATE ROLE tib_owner LOGIN PASSWORD '…';
CREATE ROLE tib_web   LOGIN PASSWORD '…';
CREATE DATABASE theindiebrand OWNER tib_owner;
\c theindiebrand
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO tib_owner;
-- Migraciones con DATABASE_URL de tib_owner (las tablas quedan a su nombre). Después:
GRANT USAGE ON SCHEMA public TO tib_web;

-- Usuarios: alta, última visita y saldo. Libro: leer y añadir, nunca UPDATE/DELETE/TRUNCATE.
GRANT SELECT, INSERT (discord_id), UPDATE (tbc, updated_at, last_seen_at) ON users TO tib_web;
GRANT SELECT, INSERT ON tbc_transactions TO tib_web;
GRANT USAGE ON SEQUENCE tbc_transactions_id_seq TO tib_web;
-- Servicios y claves: crear, editar, desactivar y revocar; nunca borrar ni cambiar un hash.
GRANT SELECT, INSERT ON services TO tib_web;
GRANT UPDATE (name, can_read, can_charge, can_credit, max_charge, max_credit, can_xp, max_xp, disabled_at) ON services TO tib_web;
GRANT SELECT, INSERT ON service_keys TO tib_web;
GRANT UPDATE (last_used_at, revoked_at, revoked_by) ON service_keys TO tib_web;
GRANT USAGE ON SEQUENCE service_keys_id_seq TO tib_web;
-- Compras (migración 0004): añadir y anotar lo devuelto; nunca borrar ni cambiar lo pagado.
GRANT SELECT, INSERT, UPDATE (to_recover, recovered) ON purchases TO tib_web;
-- Planes y suscripciones (migración 0005): nunca borrar, ni cambiar el precio que aceptó el usuario.
GRANT SELECT, INSERT, UPDATE (name, description, price, disabled_at) ON plans TO tib_web;
GRANT SELECT, INSERT, UPDATE (status, periods, period_end, cancelled_at, ended_at) ON subscriptions TO tib_web;
GRANT USAGE ON SEQUENCE subscriptions_id_seq TO tib_web;
-- Regalos, descuentos y XP (migración 0006): nunca borrar, ni cambiar a quién va un regalo o cuánto rebaja un código.
GRANT SELECT, INSERT, UPDATE (claimed_by, claimed_at, subscription_id, revoked_at) ON gifts TO tib_web;
GRANT SELECT, INSERT, UPDATE (disabled_at) ON discounts TO tib_web;
GRANT SELECT, INSERT, UPDATE (reference, reserved_until) ON discount_uses TO tib_web;
GRANT SELECT, INSERT (discord_id), UPDATE (xp, updated_at) ON community TO tib_web;
GRANT SELECT, INSERT ON xp_events TO tib_web;
GRANT USAGE ON SEQUENCE xp_events_id_seq TO tib_web;
-- Logos y avisos (migración 0007): el texto de un aviso no se cambia ni se borra.
GRANT UPDATE (logo, logo_type, logo_hash) ON plans TO tib_web;
GRANT SELECT, INSERT, UPDATE (attempts, retry_at, done_at, result) ON notices TO tib_web;
GRANT USAGE ON SEQUENCE notices_id_seq TO tib_web;
```

Si una migración nueva crea tablas, hay que repetir sus `GRANT`. Ninguno de los dos debe ser superusuario ni tener `BYPASSRLS`; solo `tib_owner` puede `ALTER TABLE … DISABLE TRIGGER`.
