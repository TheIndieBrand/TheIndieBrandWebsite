// /admin panel. it only exists for ADMIN_DISCORD_IDS, and nothing is ever deleted
import type { Identity } from "../auth.ts";
import { TbcError, type Db } from "../db/index.ts";
import { hasContentType, privateJson, SNOWFLAKE } from "../http.ts";
import { hashKey, keyHint, newKey } from "./keys.ts";
import { logoUrl, readLogo } from "./logos.ts";
import { createOffers } from "./offers.ts";
import type { KeyRow, ServiceRow, Store } from "./store.ts";
import { esc, euros, levelLine, nf, page, perms, planFields, planTable, purchaseTable, serviceFields, subscriptionTable, tbc, txTable, when, xpTable, type AdminPage } from "./views.ts";

const SERVICE_ID = /^[a-z0-9][a-z0-9-]{1,31}$/;
const PLAN_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
const NONCE = /^[0-9a-f-]{36}$/;
const MAX_ADJUST = 100_000_000;

const FLASH: Record<string, string> = {
    creado: "Servicio creado.",
    guardado: "Cambios guardados.",
    desactivado: "Servicio desactivado. Sus claves dejan de funcionar hasta que lo actives.",
    activado: "Servicio activado.",
    revocada: "Clave revocada. Deja de funcionar ya.",
    ajustado: "Saldo ajustado.",
    plan: "Plan creado. Puedes ponerle un logo aquí abajo.",
    logo: "Logo guardado.",
    sinlogo: "Logo quitado.",
    retirado: "Plan retirado. Nadie más puede suscribirse; quien ya lo tiene lo conserva.",
    ofrecido: "Plan a la venta.",
    terminada: "Suscripción terminada. No se han devuelto TBC: si hace falta, ajusta el saldo.",
    regalo: "Regalo creado. Copia el enlace y mándaselo.",
    entregado: "Regalo entregado. Ya lo tiene en su perfil.",
    anulado: "Regalo anulado. Su enlace ya no funciona.",
    codigo: "Código creado. Ya se puede usar.",
    sincodigo: "Código desactivado.",
    concodigo: "Código activado.",
    xp: "XP ajustada.",
    repetido: "Ese ajuste ya estaba aplicado: no se ha repetido.",
};

function redirect(location: string): Response {
    return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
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
    const maxXp = int(f.get("max_xp")) ?? 0;
    if (Number.isNaN(maxXp)) return "El máximo de XP debe ser un entero (0 o más).";
    if (Number.isNaN(maxCredit)) return "El máximo por abono debe ser un entero (0 o más).";
    return {
        id,
        name,
        canRead: f.get("can_read") === "1",
        canCharge: f.get("can_charge") === "1",
        canCredit: f.get("can_credit") === "1",
        maxCharge,
        maxCredit,
        canXp: f.get("can_xp") === "1",
        maxXp,
    };
}

function parsePlan(f: FormData, id: string): { id: string; name: string; description: string; price: number } | string {
    const text = (k: string) => String(f.get(k) ?? "").trim();
    const [name, description, price] = [text("name"), text("description"), text("price")];
    if (!PLAN_ID.test(id)) return "El id debe tener de 2 a 48 caracteres: minúsculas, números y guiones, empezando por letra o número.";
    if (name.length < 1 || name.length > 48) return "El nombre debe tener entre 1 y 48 caracteres.";
    if (description.length > 280) return "La descripción puede tener 280 caracteres como mucho.";
    if (!/^[0-9]{1,9}$/.test(price) || Number(price) === 0) return "El precio debe ser un entero mayor que 0.";
    return { id, name, description, price: Number(price) };
}

export function createAdmin(deps: {
    db: Db;
    store: Store;
    siteUrl: string;
    render: (status: number, page: AdminPage) => Promise<Response>;
}) {
    const { db, store, siteUrl, render: html } = deps;
    const subs = db.subscriptions;
    const offers = createOffers({ db, siteUrl, html });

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

    async function servicePage(admin: Identity, id: string, opts: { flash?: string; error?: string; draft?: Partial<ServiceRow>; plan?: Record<string, unknown> } = {}): Promise<Response | null> {
        const s = await store.service(id);
        if (!s) return null;
        const [keys, plans, movements] = await Promise.all([store.keys(id), subs.plans(id), store.transactions({ actor: `svc:${id}`, limit: 50 })]);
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
<section id="planes" aria-labelledby="h-planes">
    <h2 id="h-planes">Planes mensuales</h2>
    ${planTable(plans)}
    <details class="box"${opts.plan ? " open" : ""}>
        <summary>Nuevo plan</summary>
        <form method="post" action="/admin/servicios/${esc(s.id)}/planes" class="stack">
            ${planFields(opts.plan ?? {}, true)}
            <button class="primary">Crear plan</button>
        </form>
    </details>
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
    <p class="muted">${s.disabledAt ? "Sus claves activas vuelven a funcionar." : "Sus claves dejan de funcionar al momento y sus suscripciones no se renuevan: se pausan 3 días después de acabar el mes pagado. No se borra nada."}</p>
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

    async function planPage(admin: Identity, id: string, opts: { flash?: string; error?: string; draft?: Record<string, unknown> } = {}): Promise<Response | null> {
        const p = await subs.plan(id);
        if (!p) return null;
        const body = `
<p class="crumbs"><a href="/admin/servicios/${esc(p.serviceId)}#planes">${esc(p.serviceName)}</a></p>
<h1>${esc(p.name)} <span class="muted mono">${esc(p.id)}</span> ${p.retired ? `<span class="tag off">Retirado</span>` : ""}</h1>
<dl class="facts">
    <div><dt>Precio al mes</dt><dd><strong>${tbc(p.price)}</strong> <span class="muted">(${euros(p.price)})</span></dd></div>
    <div><dt>Suscritos</dt><dd>${nf.format(p.subscribers)}</dd></div>
</dl>
<section aria-labelledby="h-enlace">
    <h2 id="h-enlace">Enlace para suscribirse</h2>
    <p class="muted">Ponlo en el botón del servicio.</p>
    <div data-copy><pre><code>${esc(siteUrl)}/suscribirse/?plan=${esc(p.id)}</code></pre></div>
</section>
<section aria-labelledby="h-logo">
    <h2 id="h-logo">Logo</h2>
    <p class="muted">Se ve en la página de planes, al suscribirse y en el perfil. Mejor cuadrado y con fondo propio, para que se vea en claro y en oscuro.</p>
    <div class="logo">
        ${p.logoHash ? `<img src="${esc(logoUrl(siteUrl, p.id, p.logoHash))}" alt="Logo actual" width="96" height="96">` : ""}
        <label>${p.logoHash ? "Cambiar logo" : "Elegir logo"} <input type="file" accept="image/png,image/jpeg,image/webp" data-logo="/admin/planes/${esc(p.id)}/logo"><small>PNG, JPG o WebP. Se guarda al elegirlo.</small></label>
        ${p.logoHash ? `<form method="post" action="/admin/planes/${esc(p.id)}/sin-logo" class="inline"><button>Quitar logo</button></form>` : ""}
    </div>
    <p data-logo-error role="alert" class="neg"></p>
</section>
<section aria-labelledby="h-plan">
    <h2 id="h-plan">Editar</h2>
    <form method="post" action="/admin/planes/${esc(p.id)}" class="stack">
        ${planFields(opts.draft ?? { ...p }, false)}
        <button class="primary">Guardar</button>
    </form>
</section>
<section aria-labelledby="h-venta">
    <h2 id="h-venta">${p.retired ? "Volver a ofrecer" : "Retirar"}</h2>
    <p class="muted">${p.retired ? "Cualquiera podrá suscribirse otra vez." : "Nadie más podrá suscribirse. Quien ya lo tiene lo conserva y se le sigue renovando."}</p>
    <form method="post" action="/admin/planes/${esc(p.id)}/estado" class="inline">
        <input type="hidden" name="retired" value="${p.retired ? "0" : "1"}">
        <label class="check"><input type="checkbox" name="confirm" value="1" required> Confirmo</label>
        <button class="${p.retired ? "primary" : "danger"}">${p.retired ? "Ofrecer plan" : "Retirar plan"}</button>
    </form>
</section>`;
        return html(opts.error ? 400 : 200, page(p.name, admin, body, opts));
    }

    function keyCreated(admin: Identity, s: ServiceRow, key: string): Promise<Response> {
        const body = `
<p class="crumbs"><a href="/admin/servicios/${esc(s.id)}">${esc(s.name)}</a></p>
<h1>Clave nueva para ${esc(s.name)}</h1>
<p class="warn" role="alert">Cópiala ahora: no se volverá a mostrar. Guárdala como secreto en el servicio (variable de entorno), nunca en el código.</p>
<div data-copy><pre class="key"><code>${esc(key)}</code></pre></div>
<h2>Ejemplo</h2>
<pre><code>curl ${esc(siteUrl)}/api/tbc/users/&lt;id de Discord&gt; \\
  -H "Authorization: Bearer $TBC_KEY"

curl -X POST ${esc(siteUrl)}/api/tbc/users/&lt;id de Discord&gt;/charge \\
  -H "Authorization: Bearer $TBC_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"amount": 100, "reason": "pack de iconos", "reference": "pedido-123"}'</code></pre>
<p><a href="/admin/servicios/${esc(s.id)}">Volver al servicio</a></p>`;
        return html(200, page("Clave nueva", admin, body));
    }

    async function userPage(admin: Identity, id: string, opts: { flash?: string; error?: string } = {}): Promise<Response> {
        const [u, subscriptions, movements, purchases, xp, events] = await Promise.all([
            store.user(id),
            subs.ofUser(id),
            store.transactions({ discordId: id, limit: 100 }),
            store.purchases({ discordId: id, limit: 50 }),
            db.community.xp(id),
            db.community.events(id, 50),
        ]);
        const balance = u?.tbc ?? 0;
        const body = `
<p class="crumbs"><a href="/admin#usuarios">Usuarios</a></p>
<h1 class="mono">${esc(id)}</h1>
<dl class="facts">
    <div><dt>Saldo</dt><dd><strong>${tbc(balance)}</strong> <span class="muted">(${euros(balance)})</span></dd></div>
    <div><dt>Nivel</dt><dd>${levelLine(xp)}</dd></div>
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
<section aria-labelledby="h-xp">
    <h2 id="h-xp">Nivel de la comunidad</h2>
    ${xpTable(events)}
    <details class="box">
        <summary>Ajustar XP</summary>
        <form method="post" action="/admin/usuarios/${esc(id)}/xp" class="stack narrow">
            <input type="hidden" name="nonce" value="${crypto.randomUUID()}">
            <label>Cantidad <input name="delta" required inputmode="numeric" pattern="-?[0-9]{1,9}" placeholder="500 o -500" autocomplete="off"><small>Positiva suma, negativa resta.</small></label>
            <label>Motivo <input name="reason" required maxlength="64" placeholder="ganó el evento"></label>
            <label class="check"><input type="checkbox" name="confirm" value="1" required> Confirmo el ajuste</label>
            <button class="primary">Ajustar XP</button>
        </form>
    </details>
</section>
<section aria-labelledby="h-usubs">
    <h2 id="h-usubs">Suscripciones</h2>
    ${subscriptionTable(subscriptions)}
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

    // reject posts from other sites, without relying on the cookie's SameSite
    function sameOrigin(req: Request): boolean {
        if (req.headers.get("origin") !== siteUrl) return false;
        const site = req.headers.get("sec-fetch-site");
        return site === null || site === "same-origin";
    }

    async function form(req: Request): Promise<FormData | null> {
        if (!hasContentType(req, "application/x-www-form-urlencoded")) return null;
        try {
            return await req.formData();
        } catch {
            return null;
        }
    }

    // the image itself is the body, sent by the script of the page
    async function uploadLogo(req: Request, id: string): Promise<Response | null> {
        if (!(await subs.plan(id))) return null;
        const logo = readLogo(await req.arrayBuffer());
        if (typeof logo === "string") return privateJson(400, { error: logo });
        await subs.setPlanLogo(id, logo);
        return privateJson(200, { ok: true });
    }

    async function post(req: Request, url: URL, admin: Identity): Promise<Response | null> {
        const upload = /^\/admin\/planes\/([a-z0-9-]+)\/logo$/.exec(url.pathname);
        if (upload) return uploadLogo(req, upload[1]!);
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

        let m = /^\/admin\/servicios\/([a-z0-9-]+)(?:\/(claves|estado|planes))?$/.exec(p);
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
            if (sub === "planes") {
                const input = parsePlan(f, String(f.get("id") ?? "").trim());
                const draft = Object.fromEntries(f);
                if (typeof input === "string") return servicePage(admin, id, { error: input, plan: draft });
                if (!(await subs.createPlan({ ...input, serviceId: id }, by))) {
                    return servicePage(admin, id, { error: `Ya existe un plan con el id "${input.id}".`, plan: draft });
                }
                return redirect(`/admin/planes/${input.id}?ok=plan`);
            }
            const key = newKey();
            await store.createKey(id, hashKey(key), keyHint(key), by);
            return keyCreated(admin, s, key);
        }

        m = /^\/admin\/planes\/([a-z0-9-]+)(\/estado|\/sin-logo)?$/.exec(p);
        if (m) {
            const id = m[1]!;
            if (!(await subs.plan(id))) return null;
            if (m[2] === "/sin-logo") {
                await subs.setPlanLogo(id, null);
                return redirect(`/admin/planes/${id}?ok=sinlogo`);
            }
            if (m[2]) {
                if (f.get("confirm") !== "1") return planPage(admin, id, { error: "Marca «Confirmo» para cambiar el plan." });
                const retire = f.get("retired") === "1";
                await subs.setPlanRetired(id, retire);
                return redirect(`/admin/planes/${id}?ok=${retire ? "retirado" : "ofrecido"}`);
            }
            const input = parsePlan(f, id);
            if (typeof input === "string") return planPage(admin, id, { error: input, draft: Object.fromEntries(f) });
            await subs.updatePlan(input);
            return redirect(`/admin/planes/${id}?ok=guardado`);
        }

        m = /^\/admin\/suscripciones\/([0-9]{1,15})\/terminar$/.exec(p);
        if (m) {
            if (f.get("confirm") !== "1") return html(400, page("Error", admin, "", { error: "Marca «Confirmo» para terminar la suscripción." }));
            const userId = await subs.endNow(Number(m[1]));
            return userId ? redirect(`/admin/usuarios/${userId}?ok=terminada`) : redirect("/admin");
        }

        m = /^\/admin\/claves\/([0-9]{1,15})\/revocar$/.exec(p);
        if (m) {
            if (f.get("confirm") !== "1") return html(400, page("Error", admin, "", { error: "Marca «Confirmo» para revocar la clave." }));
            const serviceId = await store.revokeKey(Number(m[1]), by);
            return serviceId ? redirect(`/admin/servicios/${serviceId}?ok=revocada`) : redirect("/admin");
        }

        m = /^\/admin\/usuarios\/([0-9]{17,20})\/(ajuste|xp)$/.exec(p);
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
            if (m[2] === "xp") {
                try {
                    const r = await db.community.addXp({ discordId: id, delta, reason, reference: `admin:${nonce}`, actor: `admin:${by}` });
                    return redirect(`/admin/usuarios/${id}?ok=${r.applied ? "xp" : "repetido"}`);
                } catch (e) {
                    if (!(e instanceof TbcError)) throw e;
                    return userPage(admin, id, { error: e.code === "insufficient" ? "No tiene tanta XP." : "No se ha podido ajustar. Recarga la página." });
                }
            }
            try {
                // the reference comes from the form, so a double submit doesn't adjust twice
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
        const next = await offers.post(p, admin, f);
        return typeof next === "string" ? redirect(next) : next;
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
        m = /^\/admin\/planes\/([a-z0-9-]+)$/.exec(p);
        if (m) return planPage(admin, m[1]!, { flash });
        return offers.get(p, admin, flash);
    }

    return {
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
