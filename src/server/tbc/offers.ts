// the gifts and discount codes pages of /admin
import { SEASONS, type Season } from "./seasons.ts";
import type { Identity } from "../auth.ts";
import { cleanCode, DISCOUNT_CODE, type DiscountRow, type DiscountTarget } from "../db/discounts.ts";
import { GIFT_CODE, giftState, newGiftCode, type GiftRow, type GiftState } from "../db/gifts.ts";
import { TbcError, type Db } from "../db/index.ts";
import type { PlanRow } from "../db/subscriptions.ts";
import { SNOWFLAKE } from "../http.ts";
import { esc, nf, page, when, type AdminPage } from "./views.ts";

type Draft = Record<string, unknown>;
type Html = (status: number, page: AdminPage) => Promise<Response>;

const MAX_MONTHS = 120;
const GIFT_STATE: Record<GiftState, string> = {
    open: `<span class="tag on">Sin abrir</span>`,
    claimed: `<span class="tag">Entregado</span>`,
    revoked: `<span class="tag off">Anulado</span>`,
    expired: `<span class="tag off">Caducado</span>`,
};
const TARGET: Record<DiscountTarget, string> = { tbc: "Compra de TBC", subscriptions: "Suscripciones", all: "Las dos cosas" };

const SEASON_NAME: Record<Season, string> = {
    navidad: "Navidad",
    "ano-nuevo": "Año Nuevo",
    invierno: "invierno",
    "san-valentin": "San Valentín",
    primavera: "primavera",
    verano: "verano",
    halloween: "Halloween",
    otono: "otoño",
};

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const dayFormat = new Intl.DateTimeFormat("es-ES", { dateStyle: "long", timeZone: "Europe/Madrid" });
// limits are stored as the midnight after the last day
const lastDay = (d: Date) => dayFormat.format(new Date(d.getTime() - 1));
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());

function validDay(s: string): boolean {
    const d = new Date(`${s}T00:00:00Z`);
    return /^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(s) && !isNaN(d.getTime()) && d.toISOString().startsWith(s) && s >= today();
}

function count(s: string, max: number): number | null {
    return /^[0-9]{1,7}$/.test(s) && Number(s) > 0 && Number(s) <= max ? Number(s) : null;
}

function duration(g: GiftRow): string {
    if (g.until) return `Hasta el ${lastDay(g.until)}`;
    return g.months ? `${g.months} ${g.months === 1 ? "mes" : "meses"}` : "Para siempre";
}

const user = (id: string) => `<a class="mono" href="/admin/usuarios/${esc(id)}">${esc(id)}</a>`;
const option = (value: string, label: string, chosen: unknown) => `<option value="${esc(value)}"${chosen === value ? " selected" : ""}>${esc(label)}</option>`;
const planOptions = (plans: PlanRow[], chosen: unknown) =>
    plans.map((p) => option(p.id, `${p.serviceName}: ${p.name}${p.retired ? " (retirado)" : ""}`, chosen)).join("");

export function createOffers(deps: { db: Db; siteUrl: string; html: Html }) {
    const { db, siteUrl, html } = deps;
    const plans = async () => (await db.subscriptions.allPlans()).filter((p) => !p.serviceDisabled);

    async function giftsPage(admin: Identity, opts: { flash?: string; error?: string; draft?: Draft } = {}): Promise<Response> {
        const [all, offered] = await Promise.all([db.gifts.list(), plans()]);
        const d = opts.draft ?? {};
        const now = new Date();
        const form = offered.length
            ? `<form method="post" action="/admin/regalos" class="stack cols">
    <input type="hidden" name="code" value="${newGiftCode()}">
    <label>Qué regalas <select name="plan" required>${planOptions(offered, d.plan)}</select></label>
    <label>Cómo <select name="how">
        ${option("first", "Con enlace, para el primero que lo abra", d.how)}
        ${option("person", "Con enlace, para una persona concreta", d.how)}
        ${option("direct", "Directo a una persona, sin enlace", d.how)}
    </select></label>
    <label>Id de Discord <input name="recipient" inputmode="numeric" pattern="[0-9]{17,20}" maxlength="20" value="${esc(d.recipient)}" autocomplete="off"><small>Solo si es para una persona.</small></label>
    <label>Duración <select name="duration">
        ${option("forever", "Para siempre", d.duration)}
        ${option("months", "Unos meses", d.duration)}
        ${option("until", "Hasta un día", d.duration)}
    </select></label>
    <label>Meses <input name="months" inputmode="numeric" pattern="[0-9]{1,3}" value="${esc(d.months)}"><small>Solo con «Unos meses». Cuentan desde que se abre.</small></label>
    <label>Último día <input type="date" name="until" min="${today()}" value="${esc(d.until)}"><small>Solo con «Hasta un día». Ese día también cuenta, y el enlace caduca al acabar.</small></label>
    <button class="primary">Crear regalo</button>
</form>`
            : `<p class="muted">Primero crea un plan en un <a href="/admin#servicios">servicio</a>.</p>`;
        const body = `
<h1>Regalos</h1>
<section aria-labelledby="h-nuevo">
    <h2 id="h-nuevo">Regalar una suscripción</h2>
    <p class="muted">No cuesta TBC ni se renueva sola. A quien ya pague ese mismo plan se le cambia por el regalo, sin perder el tiempo pagado; al acabar tendrá que suscribirse otra vez, al precio de entonces.</p>
    ${form}
    <p class="muted after">La página del regalo cambia sola con la época. Ver cada decoración: ${SEASONS.map((e) => `<a href="/gift/?epoca=${e}" target="_blank" rel="noopener">${SEASON_NAME[e]}</a>`).join(", ")}.</p>
</section>
<section aria-labelledby="h-regalos">
    <h2 id="h-regalos">Regalos hechos</h2>
    ${
        all.length
            ? `<div class="scroll"><table>
<thead><tr><th>Creado</th><th>Plan</th><th>Duración</th><th>Para</th><th>Estado</th><th></th></tr></thead>
<tbody>${all
                    .map(
                        (g) => `<tr>
<td>${when(g.createdAt)}</td>
<td>${esc(g.serviceName)}: ${esc(g.planName)}</td>
<td>${duration(g)}</td>
<td>${g.claimedBy ? user(g.claimedBy) : g.recipient ? user(g.recipient) : "El primero que lo abra"}</td>
<td>${GIFT_STATE[giftState(g, now)]}</td>
<td><a href="/admin/regalos/${esc(g.code)}">Ver</a></td>
</tr>`,
                    )
                    .join("")}</tbody></table></div>`
            : `<p class="muted">Todavía no has regalado nada.</p>`
    }
</section>`;
        return html(opts.error ? 400 : 200, page("Regalos", admin, body, opts));
    }

    async function giftPage(admin: Identity, code: string, opts: { flash?: string; error?: string } = {}): Promise<Response | null> {
        const g = GIFT_CODE.test(code) ? await db.gifts.get(code) : null;
        if (!g) return null;
        const state = giftState(g, new Date());
        const body = `
<p class="crumbs"><a href="/admin/regalos">Regalos</a></p>
<h1>${esc(g.serviceName)}: ${esc(g.planName)} ${GIFT_STATE[state]}</h1>
<dl class="facts">
    <div><dt>Duración</dt><dd>${duration(g)}</dd></div>
    <div><dt>Para</dt><dd>${g.recipient ? user(g.recipient) : "El primero que lo abra"}</dd></div>
    ${g.claimedBy ? `<div><dt>Abierto por</dt><dd>${user(g.claimedBy)} <span class="muted">${when(g.claimedAt)}</span></dd></div>` : ""}
</dl>
${
    state === "open"
        ? `<section aria-labelledby="h-enlace">
    <h2 id="h-enlace">Enlace del regalo</h2>
    <p class="muted">${g.recipient ? "Solo puede abrirlo esa persona, con su cuenta de Discord." : "Se lo queda la primera persona que lo abra con su cuenta de Discord. Verlo sin pulsar «Abrir» no lo gasta."}</p>
    <div data-copy><pre class="key"><code>${esc(siteUrl)}/gift/${esc(g.code)}</code></pre></div>
</section>
<section aria-labelledby="h-anular">
    <h2 id="h-anular">Anular</h2>
    <p class="muted">El enlace deja de funcionar al momento y no se puede recuperar.</p>
    <form method="post" action="/admin/regalos/${esc(g.code)}/anular" class="inline">
        <label class="check"><input type="checkbox" name="confirm" value="1" required> Confirmo</label>
        <button class="danger">Anular regalo</button>
    </form>
</section>`
        : state === "claimed"
            ? `<p class="muted">Para quitárselo, termina la suscripción desde la página de esa persona.</p>`
            : ""
}`;
        return html(opts.error ? 400 : 200, page("Regalo", admin, body, opts));
    }

    async function discountsPage(admin: Identity, opts: { flash?: string; error?: string; draft?: Draft } = {}): Promise<Response> {
        const [all, offered] = await Promise.all([db.discounts.list(), plans()]);
        const d = opts.draft ?? { months: "1" };
        const body = `
<h1>Códigos de descuento</h1>
<section aria-labelledby="h-nuevo">
    <h2 id="h-nuevo">Nuevo código</h2>
    <p class="muted">Cada persona puede usarlo una vez. Un código no se puede editar: si te equivocas, desactívalo y crea otro.</p>
    <form method="post" action="/admin/descuentos" class="stack cols">
        <label>Código <input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9\\-]{2,31}" maxlength="32" value="${esc(d.code)}" placeholder="NAVIDAD26" autocomplete="off"><small>De 3 a 32 letras sin tilde, números y guiones. Da igual en mayúsculas o minúsculas.</small></label>
        <label>Descuento (%) <input name="percent" required inputmode="numeric" pattern="[0-9]{1,2}" value="${esc(d.percent)}"><small>De 1 a 90. Para darlo gratis, usa un regalo.</small></label>
        <label>Para <select name="target">${(Object.keys(TARGET) as DiscountTarget[]).map((t) => option(t, TARGET[t], d.target)).join("")}</select></label>
        <label>Plan <select name="plan">${option("", "Cualquiera", d.plan ?? "")}${planOptions(offered, d.plan)}</select><small>Solo para suscripciones.</small></label>
        <label>Meses rebajados <input name="months" inputmode="numeric" pattern="[0-9]{1,3}" value="${esc(d.months)}"><small>Solo para suscripciones. Vacío: todos los meses.</small></label>
        <label>Usos en total <input name="max_uses" inputmode="numeric" pattern="[0-9]{1,7}" value="${esc(d.max_uses)}" placeholder="sin límite"></label>
        <label>Último día <input type="date" name="until" min="${today()}" value="${esc(d.until)}"><small>Vacío: no caduca.</small></label>
        <button class="primary">Crear código</button>
    </form>
</section>
<section aria-labelledby="h-codigos">
    <h2 id="h-codigos">Códigos</h2>
    ${
        all.length
            ? `<div class="scroll"><table>
<thead><tr><th>Código</th><th class="num">Descuento</th><th>Para</th><th class="num">Usos</th><th>Último día</th><th>Estado</th></tr></thead>
<tbody>${all
                    .map(
                        (c) => `<tr>
<td><a class="mono" href="/admin/descuentos/${esc(c.code)}">${esc(c.code)}</a></td>
<td class="num">${c.percent} %</td>
<td>${TARGET[c.target]}</td>
<td class="num">${nf.format(c.uses)}${c.maxUses ? ` de ${nf.format(c.maxUses)}` : ""}</td>
<td>${c.expiresAt ? lastDay(c.expiresAt) : "—"}</td>
<td>${discountState(c)}</td>
</tr>`,
                    )
                    .join("")}</tbody></table></div>`
            : `<p class="muted">Todavía no hay códigos.</p>`
    }
</section>`;
        return html(opts.error ? 400 : 200, page("Descuentos", admin, body, opts));
    }

    function discountState(c: DiscountRow): string {
        if (c.disabledAt) return `<span class="tag off">Desactivado</span>`;
        if (c.expiresAt && c.expiresAt <= new Date()) return `<span class="tag off">Caducado</span>`;
        if (c.maxUses !== null && c.uses >= c.maxUses) return `<span class="tag off">Agotado</span>`;
        return `<span class="tag on">Activo</span>`;
    }

    async function discountPage(admin: Identity, code: string, opts: { flash?: string; error?: string } = {}): Promise<Response | null> {
        const c = DISCOUNT_CODE.test(code) ? await db.discounts.get(code) : null;
        if (!c) return null;
        const uses = await db.discounts.uses(code);
        const body = `
<p class="crumbs"><a href="/admin/descuentos">Descuentos</a></p>
<h1>${esc(c.code)} ${discountState(c)}</h1>
<dl class="facts">
    <div><dt>Descuento</dt><dd>${c.percent} %</dd></div>
    <div><dt>Para</dt><dd>${TARGET[c.target]}${c.planId ? ` (<a href="/admin/planes/${esc(c.planId)}">${esc(c.planId)}</a>)` : ""}</dd></div>
    ${c.target === "tbc" ? "" : `<div><dt>Meses rebajados</dt><dd>${c.months ?? "Todos"}</dd></div>`}
    <div><dt>Usos</dt><dd>${nf.format(c.uses)}${c.maxUses ? ` de ${nf.format(c.maxUses)}` : ""}</dd></div>
    <div><dt>Último día</dt><dd>${c.expiresAt ? lastDay(c.expiresAt) : "No caduca"}</dd></div>
</dl>
<section aria-labelledby="h-usos">
    <h2 id="h-usos">Quién lo ha usado</h2>
    ${
        uses.length
            ? `<div class="scroll"><table><thead><tr><th>Fecha</th><th>Usuario</th><th>En qué</th></tr></thead><tbody>${uses
                    .map((u) => `<tr><td>${when(u.createdAt)}</td><td>${user(u.discordId)}</td><td>${u.pending ? "Pago sin terminar" : u.reference.startsWith("sub:") ? "Suscripción" : "Compra de TBC"}</td></tr>`)
                    .join("")}</tbody></table></div>`
            : `<p class="muted">Nadie todavía.</p>`
    }
</section>
<section aria-labelledby="h-estado">
    <h2 id="h-estado">${c.disabledAt ? "Activar" : "Desactivar"}</h2>
    <p class="muted">${c.disabledAt ? "Se podrá volver a usar." : "Nadie más podrá usarlo. Quien ya lo tenga en su suscripción lo conserva."}</p>
    <form method="post" action="/admin/descuentos/${esc(c.code)}/estado" class="inline">
        <input type="hidden" name="disabled" value="${c.disabledAt ? "0" : "1"}">
        <label class="check"><input type="checkbox" name="confirm" value="1" required> Confirmo</label>
        <button class="${c.disabledAt ? "primary" : "danger"}">${c.disabledAt ? "Activar código" : "Desactivar código"}</button>
    </form>
</section>`;
        return html(opts.error ? 400 : 200, page(c.code, admin, body, opts));
    }

    async function createGift(admin: Identity, f: FormData): Promise<Response | string> {
        const draft = Object.fromEntries(f);
        const fail = (error: string) => giftsPage(admin, { error, draft });
        const [code, how, kind, recipient, day] = [text(f, "code"), text(f, "how"), text(f, "duration"), text(f, "recipient"), text(f, "until")];
        const months = count(text(f, "months"), MAX_MONTHS);
        if (!GIFT_CODE.test(code) || !["first", "person", "direct"].includes(how) || !["forever", "months", "until"].includes(kind)) return fail("Formulario no válido.");
        if (!(await plans()).some((p) => p.id === text(f, "plan"))) return fail("Elige un plan.");
        // an id that would be ignored is more likely a mistake
        if (how === "first" && recipient) return fail("Has puesto un id de Discord, pero el regalo es para el primero que lo abra. Elige una persona o borra el id.");
        if (how !== "first" && !SNOWFLAKE.test(recipient)) return fail("Escribe el id de Discord de esa persona (de 17 a 20 cifras).");
        if (kind === "months" && months === null) return fail(`Escribe cuántos meses, de 1 a ${MAX_MONTHS}.`);
        if (kind === "until" && !validDay(day)) return fail("Elige el último día, de hoy en adelante.");
        if (kind !== "months" && text(f, "months")) return fail("Has puesto meses, pero la duración elegida es otra.");
        if (kind !== "until" && day) return fail("Has puesto un último día, pero la duración elegida es otra.");
        try {
            await db.gifts.create(
                {
                    code,
                    planId: text(f, "plan"),
                    recipient: how === "first" ? null : recipient,
                    months: kind === "months" ? months : null,
                    lastDay: kind === "until" ? day : null,
                    direct: how === "direct",
                },
                admin.id,
            );
        } catch (e) {
            if (!(e instanceof TbcError)) throw e;
            return fail(`No se ha regalado: ${e.message}.`);
        }
        return `/admin/regalos/${code}?ok=${how === "direct" ? "entregado" : "regalo"}`;
    }

    async function createDiscount(admin: Identity, f: FormData): Promise<Response | string> {
        const draft = Object.fromEntries(f);
        const fail = (error: string) => discountsPage(admin, { error, draft });
        const code = cleanCode(f.get("code"));
        const percent = count(text(f, "percent"), 90);
        const target = text(f, "target") as DiscountTarget;
        const [plan, months, maxUses, day] = [text(f, "plan"), text(f, "months"), text(f, "max_uses"), text(f, "until")];
        if (!DISCOUNT_CODE.test(code)) return fail("El código debe tener de 3 a 32 letras sin tilde, números o guiones, y no empezar por guion.");
        if (percent === null) return fail("El descuento debe ser un entero de 1 a 90.");
        if (!(target in TARGET)) return fail("Elige para qué sirve.");
        if (plan && target === "tbc") return fail("Un código para comprar TBC no lleva plan.");
        if (plan && !(await plans()).some((p) => p.id === plan)) return fail("Ese plan no existe.");
        if (months && count(months, MAX_MONTHS) === null) return fail(`Los meses rebajados van de 1 a ${MAX_MONTHS}, o vacío para todos.`);
        if (maxUses && count(maxUses, 9_999_999) === null) return fail("Los usos deben ser un entero mayor que 0, o quedar vacíos.");
        if (day && !validDay(day)) return fail("El último día debe ser de hoy en adelante.");
        const created = await db.discounts.create(
            {
                code,
                percent,
                target,
                planId: plan || null,
                months: target === "tbc" || !months ? null : Number(months),
                maxUses: maxUses ? Number(maxUses) : null,
                lastDay: day || null,
            },
            admin.id,
        );
        return created ? `/admin/descuentos/${code}?ok=codigo` : fail(`Ya existe el código ${code}.`);
    }

    return {
        async get(path: string, admin: Identity, flash?: string): Promise<Response | null> {
            if (path === "/admin/regalos") return giftsPage(admin, { flash });
            if (path === "/admin/descuentos") return discountsPage(admin, { flash });
            const m = /^\/admin\/(regalos|descuentos)\/([A-Za-z0-9_-]{3,32})$/.exec(path);
            if (!m) return null;
            return m[1] === "regalos" ? giftPage(admin, m[2]!, { flash }) : discountPage(admin, m[2]!, { flash });
        },

        // a string is where to go next
        async post(path: string, admin: Identity, f: FormData): Promise<Response | string | null> {
            if (path === "/admin/regalos") return createGift(admin, f);
            if (path === "/admin/descuentos") return createDiscount(admin, f);
            let m = /^\/admin\/regalos\/([A-Za-z0-9_-]{22})\/anular$/.exec(path);
            if (m) {
                if (f.get("confirm") !== "1") return giftPage(admin, m[1]!, { error: "Marca «Confirmo» para anular el regalo." });
                if (!(await db.gifts.revoke(m[1]!))) return giftPage(admin, m[1]!, { error: "Ese regalo ya estaba abierto o anulado." });
                return `/admin/regalos/${m[1]}?ok=anulado`;
            }
            m = /^\/admin\/descuentos\/([A-Z0-9-]{3,32})\/estado$/.exec(path);
            if (m) {
                if (f.get("confirm") !== "1") return discountPage(admin, m[1]!, { error: "Marca «Confirmo» para cambiar el código." });
                const disable = f.get("disabled") === "1";
                await db.discounts.setDisabled(m[1]!, disable);
                return `/admin/descuentos/${m[1]}?ok=${disable ? "sincodigo" : "concodigo"}`;
            }
            return null;
        },
    };
}
