/**
 * Panel de administración en /admin: servicios, claves, usuarios y libro de TBC.
 *
 * - La página (cabecera, pie, estilos) es src/pages/admin/index.astro; aquí se genera el contenido,
 *   que server/app.ts mete en ella. Funciona con formularios normales, sin JavaScript propio.
 * - Solo entran los ids de ADMIN_DISCORD_IDS; para cualquier otro, /admin no existe (404).
 *   Quien no es administrador ni siquiera sabe que el panel está ahí.
 * - Cada POST exige que `Origin` sea exactamente el de la web: un formulario de otro sitio no puede
 *   usar la sesión del administrador. No se depende del SameSite de la cookie, que pone el LoginServer.
 * - Nada se borra: los servicios se desactivan, las claves se revocan y los saldos se corrigen con
 *   un movimiento nuevo (con motivo y quién lo hizo).
 */
import type { Identity } from "../auth.ts";
import { TbcError, type Db } from "../db/index.ts";
import { hashKey, keyHint, newKey } from "./keys.ts";
import type { KeyRow, PurchaseRow, ServiceRow, Store, TxRow } from "./store.ts";

const SNOWFLAKE = /^[0-9]{17,20}$/;
const SERVICE_ID = /^[a-z0-9][a-z0-9-]{1,31}$/;
const NONCE = /^[0-9a-f-]{36}$/;
const MAX_ADJUST = 100_000_000;

const FLASH: Record<string, string> = {
    creado: "Servicio creado.",
    guardado: "Cambios guardados.",
    desactivado: "Servicio desactivado. Sus claves dejan de funcionar hasta que lo actives.",
    activado: "Servicio activado.",
    revocada: "Clave revocada. Deja de funcionar ya.",
    ajustado: "Saldo ajustado.",
    repetido: "Ese ajuste ya estaba aplicado: no se ha repetido.",
};

// --- Utilidades de HTML ------------------------------------------------------

export function esc(v: unknown): string {
    return String(v ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

const nf = new Intl.NumberFormat("es-ES");
const eur = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" });
const df = new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Madrid" });

const tbc = (n: number) => `${nf.format(n)} TBC`;
const signed = (n: number) => (n > 0 ? `+${nf.format(n)}` : nf.format(n));
/** 1 TBC = 0,01 €. */
const euros = (n: number) => eur.format(n / 100);
const when = (d: Date | null) => (d ? df.format(d) : "—");

/** Contenido de una página del panel, sin la cabecera ni el pie de la web. */
export interface AdminPage {
    title: string;
    content: string;
}

function page(title: string, admin: Identity, body: string, opts: { flash?: string; error?: string } = {}): AdminPage {
    return {
        title: esc(`${title} · Administración: The Indie Brand`),
        content: `<nav class="admin-nav" aria-label="Administración">
    <a href="/admin">Resumen</a>
    <a href="/admin#usuarios">Usuarios</a>
    <a href="/admin#servicios">Servicios</a>
    <a href="/admin#compras">Compras</a>
    <a href="/admin#movimientos">Movimientos</a>
    <span class="who">${admin.avatarUrl ? `<img src="${esc(admin.avatarUrl)}" alt="" width="24" height="24">` : ""}${esc(admin.name)}</span>
</nav>
${opts.flash ? `<p class="flash" role="status">${esc(opts.flash)}</p>` : ""}
${opts.error ? `<p class="error" role="alert">${esc(opts.error)}</p>` : ""}
${body}`,
    };
}

function redirect(location: string): Response {
    return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
}

function actorCell(actor: string | null): string {
    if (!actor) return `<span class="muted">—</span>`;
    if (actor.startsWith("svc:")) {
        const id = actor.slice(4);
        return `<a href="/admin/servicios/${esc(id)}">${esc(id)}</a>`;
    }
    if (actor.startsWith("admin:")) return `ajuste <span class="muted mono">${esc(actor.slice(6))}</span>`;
    return esc(actor);
}

function txTable(rows: TxRow[], opts: { showUser: boolean }): string {
    if (rows.length === 0) return `<p class="muted">Sin movimientos.</p>`;
    return `<div class="scroll"><table>
<thead><tr><th>Fecha</th>${opts.showUser ? "<th>Usuario</th>" : ""}<th class="num">Cambio</th><th class="num">Saldo</th><th>Motivo</th><th>Quién</th><th>Referencia</th></tr></thead>
<tbody>${rows
        .map(
            (t) => `<tr>
<td>${when(t.createdAt)}</td>
${opts.showUser ? `<td><a class="mono" href="/admin/usuarios/${esc(t.discordId)}">${esc(t.discordId)}</a></td>` : ""}
<td class="num ${t.delta < 0 ? "neg" : "pos"}">${signed(t.delta)}</td>
<td class="num">${nf.format(t.balanceAfter)}</td>
<td>${esc(t.reason)}</td>
<td>${actorCell(t.actor)}</td>
<td class="mono muted">${esc(t.reference ?? "")}</td>
</tr>`,
        )
        .join("")}</tbody></table></div>`;
}

function purchaseTable(rows: PurchaseRow[], opts: { showUser: boolean }): string {
    if (rows.length === 0) return `<p class="muted">Sin compras.</p>`;
    const state = (p: PurchaseRow) => {
        if (p.toRecover === 0) return `<span class="tag on">Pagada</span>`;
        const owed = p.toRecover - p.recovered;
        return `<span class="tag off">Devuelta</span> ${nf.format(p.recovered)} TBC retirados${owed > 0 ? `, <strong class="neg">faltan ${nf.format(owed)}</strong>` : ""}`;
    };
    return `<div class="scroll"><table>
<thead><tr><th>Fecha</th>${opts.showUser ? "<th>Usuario</th>" : ""}<th class="num">Pagado</th><th class="num">TBC</th><th>Estado</th><th>Pago en Stripe</th></tr></thead>
<tbody>${rows
        .map(
            (p) => `<tr>
<td>${when(p.createdAt)}</td>
${opts.showUser ? `<td><a class="mono" href="/admin/usuarios/${esc(p.discordId)}">${esc(p.discordId)}</a></td>` : ""}
<td class="num">${euros(p.cents)}</td>
<td class="num">${nf.format(p.tbc)}</td>
<td>${state(p)}</td>
<td class="mono muted">${esc(p.paymentIntent)}</td>
</tr>`,
        )
        .join("")}</tbody></table></div>`;
}

function perms(s: ServiceRow): string {
    const p = [s.canRead && "leer", s.canCharge && "cobrar", s.canCredit && "abonar"].filter(Boolean);
    return p.length ? p.join(", ") : `<span class="muted">ninguno</span>`;
}

function serviceFields(s: Partial<ServiceRow>, isNew: boolean): string {
    return `
${isNew ? `<label>Id <input name="id" required pattern="[a-z0-9][a-z0-9\\-]{1,31}" maxlength="32" value="${esc(s.id)}" placeholder="nagatoro" autocomplete="off"><small>Minúsculas, números y guiones. No se puede cambiar.</small></label>` : ""}
<label>Nombre <input name="name" required maxlength="64" value="${esc(s.name)}" placeholder="Nagatoro"></label>
<fieldset><legend>Permisos</legend>
    <label class="check"><input type="checkbox" name="can_read" value="1"${s.canRead ? " checked" : ""}> Leer saldos</label>
    <label class="check"><input type="checkbox" name="can_charge" value="1"${s.canCharge ? " checked" : ""}> Cobrar</label>
    <label class="check"><input type="checkbox" name="can_credit" value="1"${s.canCredit ? " checked" : ""}> Abonar</label>
</fieldset>
<label>Máximo por cobro <input name="max_charge" inputmode="numeric" pattern="[0-9]*" value="${s.maxCharge ?? ""}" placeholder="sin tope"><small>En TBC. Vacío: sin tope.</small></label>
<label>Máximo por abono <input name="max_credit" inputmode="numeric" pattern="[0-9]*" required value="${s.maxCredit ?? 0}"><small>En TBC. Con 0 no puede abonar nada aunque tenga el permiso.</small></label>`;
}

type ServiceInput = Omit<ServiceRow, "createdAt" | "disabledAt">;

function parseService(f: FormData, id: string): ServiceInput | string {
    const name = String(f.get("name") ?? "").trim();
    if (!SERVICE_ID.test(id)) return "El id debe tener de 2 a 32 caracteres: minúsculas, números y guiones, empezando por letra o número.";
    if (name.length < 1 || name.length > 64) return "El nombre debe tener entre 1 y 64 caracteres.";
    const int = (v: FormDataEntryValue | null) => {
        const s = String(v ?? "").trim();
        return s === "" ? null : /^[0-9]{1,15}$/.test(s) ? Number(s) : NaN;
    };
    const maxCharge = int(f.get("max_charge"));
    const maxCredit = int(f.get("max_credit")) ?? 0;
    if (Number.isNaN(maxCharge) || maxCharge === 0) return "El máximo por cobro debe ser un entero mayor que 0, o quedar vacío.";
    if (Number.isNaN(maxCredit)) return "El máximo por abono debe ser un entero (0 o más).";
    return {
        id,
        name,
        canRead: f.get("can_read") === "1",
        canCharge: f.get("can_charge") === "1",
        canCredit: f.get("can_credit") === "1",
        maxCharge,
        maxCredit,
    };
}

// --- Páginas -----------------------------------------------------------------

export function createAdmin(deps: {
    db: Db;
    store: Store;
    siteUrl: string;
    /** Mete el contenido en la página /admin de Astro. */
    render: (status: number, page: AdminPage) => Promise<Response>;
}) {
    const { db, store, siteUrl, render: html } = deps;

    async function home(admin: Identity, flash?: string, error?: string, draft: Partial<ServiceRow> = {}): Promise<Response> {
        const [services, recent, purchases] = await Promise.all([
            store.services(),
            store.transactions({ limit: 30 }),
            store.purchases({ limit: 20 }),
        ]);
        const body = `
<h1>Resumen</h1>
<section id="usuarios" aria-labelledby="h-usuarios">
    <h2 id="h-usuarios">Buscar usuario</h2>
    <form method="get" action="/admin/usuarios" class="inline">
        <label>Id de Discord <input name="id" required inputmode="numeric" pattern="[0-9]{17,20}" maxlength="20" autocomplete="off"></label>
        <button>Ver usuario</button>
    </form>
</section>
<section id="servicios" aria-labelledby="h-servicios">
    <h2 id="h-servicios">Servicios</h2>
    ${
        services.length
            ? `<div class="scroll"><table>
<thead><tr><th>Servicio</th><th>Permisos</th><th class="num">Máx. cobro</th><th class="num">Máx. abono</th><th class="num">Claves activas</th><th>Estado</th></tr></thead>
<tbody>${services
                    .map(
                        (s) => `<tr>
<td><a href="/admin/servicios/${esc(s.id)}">${esc(s.name)}</a> <span class="muted mono">${esc(s.id)}</span></td>
<td>${perms(s)}</td>
<td class="num">${s.maxCharge === null ? "sin tope" : nf.format(s.maxCharge)}</td>
<td class="num">${nf.format(s.maxCredit)}</td>
<td class="num">${s.activeKeys}</td>
<td>${s.disabledAt ? `<span class="tag off">Desactivado</span>` : `<span class="tag on">Activo</span>`}</td>
</tr>`,
                    )
                    .join("")}</tbody></table></div>`
            : `<p class="muted">Todavía no hay servicios.</p>`
    }
    <details class="box"${error ? " open" : ""}>
        <summary>Nuevo servicio</summary>
        <form method="post" action="/admin/servicios" class="stack">
            ${serviceFields(draft, true)}
            <button class="primary">Crear servicio</button>
        </form>
    </details>
</section>
<section id="compras" aria-labelledby="h-compras">
    <h2 id="h-compras">Últimas compras</h2>
    ${purchaseTable(purchases, { showUser: true })}
</section>
<section id="movimientos" aria-labelledby="h-mov">
    <h2 id="h-mov">Últimos movimientos</h2>
    ${txTable(recent, { showUser: true })}
</section>`;
        return html(error ? 400 : 200, page("Resumen", admin, body, { flash, error }));
    }

    async function servicePage(admin: Identity, id: string, opts: { flash?: string; error?: string; draft?: Partial<ServiceRow> } = {}): Promise<Response | null> {
        const s = await store.service(id);
        if (!s) return null;
        const [keys, movements] = await Promise.all([store.keys(id), store.transactions({ actor: `svc:${id}`, limit: 50 })]);
        const keyRows = (k: KeyRow) => `<tr>
<td class="mono">${esc(k.hint)}</td>
<td>${when(k.createdAt)}</td>
<td>${when(k.lastUsedAt)}</td>
<td>${k.revokedAt ? `Revocada el ${when(k.revokedAt)}` : `<span class="tag on">Activa</span>`}</td>
<td>${
            k.revokedAt
                ? ""
                : `<form method="post" action="/admin/claves/${k.id}/revocar" class="inline">
<label class="check"><input type="checkbox" name="confirm" value="1" required> Confirmo</label>
<button class="danger">Revocar</button></form>`
        }</td>
</tr>`;
        const body = `
<p class="crumbs"><a href="/admin#servicios">Servicios</a></p>
<h1>${esc(s.name)} <span class="muted mono">${esc(s.id)}</span> ${s.disabledAt ? `<span class="tag off">Desactivado</span>` : ""}</h1>
<section aria-labelledby="h-claves">
    <h2 id="h-claves">Claves</h2>
    <p class="muted">Una clave se ve una sola vez, al crearla. Si se pierde, revócala y crea otra.</p>
    ${keys.length ? `<div class="scroll"><table><thead><tr><th>Clave</th><th>Creada</th><th>Último uso</th><th>Estado</th><th></th></tr></thead><tbody>${keys.map(keyRows).join("")}</tbody></table></div>` : `<p class="muted">Sin claves.</p>`}
    <form method="post" action="/admin/servicios/${esc(s.id)}/claves"><button class="primary">Crear clave</button></form>
</section>
<section aria-labelledby="h-ajustes">
    <h2 id="h-ajustes">Permisos y topes</h2>
    <form method="post" action="/admin/servicios/${esc(s.id)}" class="stack">
        ${serviceFields(opts.draft ?? s, false)}
        <button class="primary">Guardar</button>
    </form>
</section>
<section aria-labelledby="h-estado">
    <h2 id="h-estado">${s.disabledAt ? "Activar" : "Desactivar"}</h2>
    <p class="muted">${s.disabledAt ? "Sus claves activas vuelven a funcionar." : "Sus claves dejan de funcionar al momento. No se borra nada."}</p>
    <form method="post" action="/admin/servicios/${esc(s.id)}/estado" class="inline">
        <input type="hidden" name="disabled" value="${s.disabledAt ? "0" : "1"}">
        <label class="check"><input type="checkbox" name="confirm" value="1" required> Confirmo</label>
        <button class="${s.disabledAt ? "primary" : "danger"}">${s.disabledAt ? "Activar servicio" : "Desactivar servicio"}</button>
    </form>
</section>
<section aria-labelledby="h-smov">
    <h2 id="h-smov">Movimientos de este servicio</h2>
    ${txTable(movements, { showUser: true })}
</section>`;
        return html(opts.error ? 400 : 200, page(s.name, admin, body, opts));
    }

    function keyCreated(admin: Identity, s: ServiceRow, key: string): Promise<Response> {
        const body = `
<p class="crumbs"><a href="/admin/servicios/${esc(s.id)}">${esc(s.name)}</a></p>
<h1>Clave nueva para ${esc(s.name)}</h1>
<p class="warn" role="alert">Cópiala ahora: no se volverá a mostrar. Guárdala como secreto en el servicio (variable de entorno), nunca en el código.</p>
<pre class="key"><code>${esc(key)}</code></pre>
<h2>Ejemplo</h2>
<pre><code>curl ${esc(siteUrl)}/api/tbc/users/&lt;id de Discord&gt; \\
  -H "Authorization: Bearer $TBC_KEY"

curl -X POST ${esc(siteUrl)}/api/tbc/users/&lt;id de Discord&gt;/charge \\
  -H "Authorization: Bearer $TBC_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"amount": 100, "reason": "suscripción", "reference": "pedido-123"}'</code></pre>
<p><a href="/admin/servicios/${esc(s.id)}">Volver al servicio</a></p>`;
        return html(200, page("Clave nueva", admin, body));
    }

    async function userPage(admin: Identity, id: string, opts: { flash?: string; error?: string } = {}): Promise<Response> {
        const [u, movements, purchases] = await Promise.all([
            store.user(id),
            store.transactions({ discordId: id, limit: 100 }),
            store.purchases({ discordId: id, limit: 50 }),
        ]);
        const balance = u?.tbc ?? 0;
        const body = `
<p class="crumbs"><a href="/admin#usuarios">Usuarios</a></p>
<h1 class="mono">${esc(id)}</h1>
<dl class="facts">
    <div><dt>Saldo</dt><dd><strong>${tbc(balance)}</strong> <span class="muted">(${euros(balance)})</span></dd></div>
    <div><dt>Alta</dt><dd>${u ? when(u.createdAt) : `<span class="muted">Aún no existe: nunca entró en la web ni recibió TBC.</span>`}</dd></div>
    ${u ? `<div><dt>Última visita</dt><dd>${when(u.lastSeenAt)}</dd></div>` : ""}
</dl>
<section aria-labelledby="h-ajuste">
    <h2 id="h-ajuste">Ajustar saldo</h2>
    <p class="muted">Queda en el libro como ajuste hecho por ti, con el motivo. Para corregir un error, haz el movimiento contrario.</p>
    <form method="post" action="/admin/usuarios/${esc(id)}/ajuste" class="stack narrow">
        <input type="hidden" name="nonce" value="${crypto.randomUUID()}">
        <label>Cantidad <input name="delta" required inputmode="numeric" pattern="-?[0-9]{1,9}" placeholder="500 o -500" autocomplete="off"><small>En TBC. Positiva suma, negativa resta.</small></label>
        <label>Motivo <input name="reason" required maxlength="64" placeholder="devolución pedido 42"><small>El usuario lo verá en sus movimientos.</small></label>
        <label class="check"><input type="checkbox" name="confirm" value="1" required> Confirmo el ajuste</label>
        <button class="primary">Aplicar ajuste</button>
    </form>
</section>
<section aria-labelledby="h-ucompras">
    <h2 id="h-ucompras">Compras</h2>
    ${purchaseTable(purchases, { showUser: false })}
</section>
<section aria-labelledby="h-umov">
    <h2 id="h-umov">Movimientos</h2>
    ${txTable(movements, { showUser: false })}
</section>`;
        return html(opts.error ? 400 : 200, page(id, admin, body, opts));
    }

    /** POST desde otra web (o sin Origin): fuera. */
    function sameOrigin(req: Request): boolean {
        if (req.headers.get("origin") !== siteUrl) return false;
        const site = req.headers.get("sec-fetch-site");
        return site === null || site === "same-origin";
    }

    async function form(req: Request): Promise<FormData | null> {
        if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers.get("content-type") ?? "")) return null;
        try {
            return await req.formData();
        } catch {
            return null;
        }
    }

    async function post(req: Request, url: URL, admin: Identity): Promise<Response | null> {
        const by = admin.id;
        const p = url.pathname;
        const f = await form(req);
        if (!f) return html(400, page("Error", admin, "", { error: "Formulario no válido." }));

        if (p === "/admin/servicios") {
            const input = parseService(f, String(f.get("id") ?? "").trim());
            if (typeof input === "string") return home(admin, undefined, input, Object.fromEntries(f) as any);
            if (!(await store.createService(input, by))) return home(admin, undefined, `Ya existe un servicio con el id "${input.id}".`, input);
            return redirect(`/admin/servicios/${input.id}?ok=creado`);
        }

        let m = /^\/admin\/servicios\/([a-z0-9-]+)(?:\/(claves|estado))?$/.exec(p);
        if (m) {
            const [, id, sub] = m as unknown as [string, string, string | undefined];
            const s = await store.service(id);
            if (!s) return null;
            if (!sub) {
                const input = parseService(f, id);
                if (typeof input === "string") {
                    return servicePage(admin, id, { error: input, draft: { ...s, ...(Object.fromEntries(f) as any) } });
                }
                await store.updateService(input);
                return redirect(`/admin/servicios/${id}?ok=guardado`);
            }
            if (sub === "estado") {
                if (f.get("confirm") !== "1") return servicePage(admin, id, { error: "Marca «Confirmo» para cambiar el estado." });
                const disable = f.get("disabled") === "1";
                await store.setServiceDisabled(id, disable);
                return redirect(`/admin/servicios/${id}?ok=${disable ? "desactivado" : "activado"}`);
            }
            // sub === "claves"
            const key = newKey();
            await store.createKey(id, hashKey(key), keyHint(key), by);
            return keyCreated(admin, s, key);
        }

        m = /^\/admin\/claves\/([0-9]{1,15})\/revocar$/.exec(p);
        if (m) {
            if (f.get("confirm") !== "1") return html(400, page("Error", admin, "", { error: "Marca «Confirmo» para revocar la clave." }));
            const serviceId = await store.revokeKey(Number(m[1]), by);
            return serviceId ? redirect(`/admin/servicios/${serviceId}?ok=revocada`) : redirect("/admin");
        }

        m = /^\/admin\/usuarios\/([0-9]{17,20})\/ajuste$/.exec(p);
        if (m) {
            const id = m[1]!;
            const rawDelta = String(f.get("delta") ?? "").trim();
            const reason = String(f.get("reason") ?? "").trim();
            const nonce = String(f.get("nonce") ?? "");
            if (f.get("confirm") !== "1") return userPage(admin, id, { error: "Marca «Confirmo el ajuste»." });
            if (!/^-?[0-9]{1,9}$/.test(rawDelta) || Number(rawDelta) === 0 || Math.abs(Number(rawDelta)) > MAX_ADJUST) {
                return userPage(admin, id, { error: `La cantidad debe ser un entero distinto de 0 (como mucho ${nf.format(MAX_ADJUST)}).` });
            }
            if (reason.length < 1 || reason.length > 64) return userPage(admin, id, { error: "El motivo debe tener entre 1 y 64 caracteres." });
            if (!NONCE.test(nonce)) return userPage(admin, id, { error: "Formulario caducado: vuelve a intentarlo." });
            const delta = Number(rawDelta);
            try {
                // La referencia sale del formulario: enviarlo dos veces (doble clic, recargar) no ajusta dos veces.
                const r = await db.applyTbc(id, delta, reason, `admin:${nonce}`, { actor: `admin:${by}`, createUser: delta > 0 });
                return redirect(`/admin/usuarios/${id}?ok=${r.applied ? "ajustado" : "repetido"}`);
            } catch (e) {
                if (!(e instanceof TbcError)) throw e;
                const msg =
                    e.code === "insufficient" || e.code === "unknown_user"
                        ? "No hay saldo suficiente para restar esa cantidad."
                        : e.code === "conflict"
                            ? "Ese formulario ya se usó con otra cantidad. Recarga la página."
                            : e.message;
                return userPage(admin, id, { error: msg });
            }
        }
        return null;
    }

    async function get(url: URL, admin: Identity): Promise<Response | null> {
        const p = url.pathname;
        const flash = FLASH[url.searchParams.get("ok") ?? ""];
        if (p === "/admin" || p === "/admin/") return home(admin, flash);
        if (p === "/admin/usuarios") {
            const id = (url.searchParams.get("id") ?? "").trim();
            if (SNOWFLAKE.test(id)) return redirect(`/admin/usuarios/${id}`);
            return home(admin, undefined, "Escribe un id de Discord (de 17 a 20 cifras).");
        }
        let m = /^\/admin\/usuarios\/([0-9]{17,20})$/.exec(p);
        if (m) return userPage(admin, m[1]!, { flash });
        m = /^\/admin\/servicios\/([a-z0-9-]+)$/.exec(p);
        if (m) return servicePage(admin, m[1]!, { flash });
        return null;
    }

    return {
        /** null = ruta que no existe (el llamante responde 404). */
        async handle(req: Request, url: URL, admin: Identity): Promise<Response | null> {
            if (req.method === "GET" || req.method === "HEAD") return get(url, admin);
            if (req.method === "POST") {
                if (!sameOrigin(req)) return new Response("Origen no permitido", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
                return post(req, url, admin);
            }
            return null;
        },
    };
}
