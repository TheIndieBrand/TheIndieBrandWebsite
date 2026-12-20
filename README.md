# theindiebrand.es

Web de [The Indie Brand](https://theindiebrand.es): los proyectos de la marca, el perfil con TBC (las monedas de la marca), las compras y suscripciones, su API y el panel de administración.

Astro estático y Tailwind, servidos por un servidor propio en Bun, con PostgreSQL y Drizzle. El inicio de sesión usa [LoginServer](https://github.com/TheIndieBrand/LoginServer).

## Empezar

Hace falta [Bun](https://bun.sh) y, para `bun run local`, Docker.

```bash
bun install
bun run local
```

Abre `http://localhost:3000`. Funciona entera con base de datos, inicio de sesión y pagos simulados, sin configurar nada.

## Comandos

| Comando | Qué hace |
| --- | --- |
| `bun run dev` | Solo las páginas, con recarga |
| `bun run local` | Todo en local, con servicios simulados |
| `bun run check` | Comprueba los tipos |
| `bun test` | Pruebas |
| `bun run build` | Compila en `dist/` |
| `bun run start` | Sirve `dist/` y la API |

Las variables están explicadas en [`.env.example`](.env.example). Despliegue, permisos de la base de datos y Stripe: [`src/server/README.md`](src/server/README.md). API de TBC para servicios: [theindiebrand.es/docs](https://theindiebrand.es/docs/).

## Licencia

[MIT](LICENSE).
