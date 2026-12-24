// html pieces of the /admin panel
import type { Identity } from "../auth.ts";
import type { XpEvent } from "../db/community.ts";
import { nextPrice, type PlanRow, type SubscriptionRow } from "../db/subscriptions.ts";
import { levelOf } from "./levels.ts";
import type { PurchaseRow, ServiceRow, TxRow } from "./store.ts";

export function esc(v: unknown): string {
    return String(v ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

export const nf = new Intl.NumberFormat("es-ES");
const eur = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" });
const df = new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Madrid" });

export const tbc = (n: number) => `${nf.format(n)} TBC`;
const signed = (n: number) => (n > 0 ? `+${nf.format(n)}` : nf.format(n));
export const euros = (n: number) => eur.format(n / 100);
export const when = (d: Date | null) => (d ? df.format(d) : "—");

export interface AdminPage {
    title: string;
    content: string;
}

export function page(title: string, admin: Identity, body: string, opts: { flash?: string; error?: string } = {}): AdminPage {
    return {
        title: esc(`${title} · Administración: The Indie Brand`),
        content: `<nav class="admin-nav" aria-label="Administración">
    <a href="/admin">Resumen</a>
    <a href="/admin#usuarios">Usuarios</a>
    <a href="/admin#servicios">Servicios</a>
    <a href="/admin/regalos">Regalos</a>
    <a href="/admin/descuentos">Descuentos</a>
    <a href="/admin#compras">Compras</a>
    <a href="/admin#movimientos">Movimientos</a>
    <span class="who">${admin.avatarUrl ? `<img src="${esc(admin.avatarUrl)}" alt="" width="24" height="24">` : ""}${esc(admin.name)}</span>
</nav>
${opts.flash ? `<p class="flash" role="status">${esc(opts.flash)}</p>` : ""}
${opts.error ? `<p class="error" role="alert">${esc(opts.error)}</p>` : ""}
${body}`,
    };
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

export function txTable(rows: TxRow[], opts: { showUser: boolean }): string {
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

export function purchaseTable(rows: PurchaseRow[], opts: { showUser: boolean }): string {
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

export function levelLine(xp: number): string {
    const l = levelOf(xp);
    return `${l.level}, ${esc(l.name)} <span class="muted">(${nf.format(xp)} XP)</span>`;
}

export function xpTable(rows: XpEvent[]): string {
    if (rows.length === 0) return `<p class="muted">Sin XP.</p>`;
    return `<div class="scroll"><table>
<thead><tr><th>Fecha</th><th class="num">XP</th><th>Motivo</th><th>Quién</th></tr></thead>
<tbody>${rows
        .map((e) => `<tr><td>${when(e.createdAt)}</td><td class="num ${e.delta < 0 ? "neg" : "pos"}">${signed(e.delta)}</td><td>${esc(e.reason)}</td><td>${actorCell(e.actor)}</td></tr>`)
        .join("")}</tbody></table></div>`;
}

const SUB_STATUS = { active: "Activa", past_due: "Sin renovar", paused: "Pausada", ended: "Terminada" } as const;

export function subscriptionTable(rows: SubscriptionRow[]): string {
    if (rows.length === 0) return `<p class="muted">Sin suscripciones.</p>`;
    return `<div class="scroll"><table>
<thead><tr><th>Plan</th><th>Servicio</th><th class="num">TBC al mes</th><th>Estado</th><th>Hasta</th><th></th></tr></thead>
<tbody>${rows
        .map(
            (s) => `<tr>
<td><a href="/admin/planes/${esc(s.planId)}">${esc(s.planName)}</a></td>
<td><a href="/admin/servicios/${esc(s.serviceId)}">${esc(s.serviceName)}</a></td>
<td class="num">${s.gift ? "Regalo" : nf.format(nextPrice(s))}${s.discount ? ` <span class="muted mono">${esc(s.discount.code)}</span>` : ""}</td>
<td><span class="tag ${s.status === "active" ? "on" : "off"}">${SUB_STATUS[s.status]}</span>${s.cancelledAt ? " no se renueva" : ""}</td>
<td>${s.periodEnd ? when(s.periodEnd) : "Para siempre"}</td>
<td><form method="post" action="/admin/suscripciones/${s.id}/terminar" class="inline">
<label class="check"><input type="checkbox" name="confirm" value="1" required> Confirmo</label>
<button class="danger">Terminar</button></form></td>
</tr>`,
        )
        .join("")}</tbody></table></div>`;
}

export function planTable(rows: PlanRow[]): string {
    if (rows.length === 0) return `<p class="muted">Sin planes.</p>`;
    return `<div class="scroll"><table>
<thead><tr><th>Plan</th><th class="num">TBC al mes</th><th class="num">Suscritos</th><th>Estado</th></tr></thead>
<tbody>${rows
        .map(
            (p) => `<tr>
<td><a href="/admin/planes/${esc(p.id)}">${esc(p.name)}</a> <span class="muted mono">${esc(p.id)}</span></td>
<td class="num">${nf.format(p.price)}</td>
<td class="num">${nf.format(p.subscribers)}</td>
<td>${p.retired ? `<span class="tag off">Retirado</span>` : `<span class="tag on">A la venta</span>`}</td>
</tr>`,
        )
        .join("")}</tbody></table></div>`;
}

export function planFields(p: { id?: unknown; name?: unknown; description?: unknown; price?: unknown }, isNew: boolean): string {
    return `
${isNew ? `<label>Id <input name="id" required pattern="[a-z0-9][a-z0-9\\-]{1,47}" maxlength="48" value="${esc(p.id)}" autocomplete="off"><small>Minúsculas, números y guiones. Va en el enlace y no se puede cambiar.</small></label>` : ""}
<label>Nombre <input name="name" required maxlength="48" value="${esc(p.name)}"></label>
<label>Qué incluye <input name="description" maxlength="280" value="${esc(p.description)}"><small>El usuario lo lee antes de suscribirse.</small></label>
<label>Precio al mes <input name="price" required inputmode="numeric" pattern="[0-9]{1,9}" value="${esc(p.price)}"><small>En TBC. 100 TBC son 1 €.${isNew ? "" : " Solo vale para quien se suscriba a partir de ahora: los demás conservan el suyo."}</small></label>`;
}

export function perms(s: ServiceRow): string {
    const p = [s.canRead && "leer", s.canCharge && "cobrar", s.canCredit && "abonar", s.canXp && "sumar XP"].filter(Boolean);
    return p.length ? p.join(", ") : `<span class="muted">ninguno</span>`;
}

export function serviceFields(s: Partial<ServiceRow>, isNew: boolean): string {
    return `
${isNew ? `<label>Id <input name="id" required pattern="[a-z0-9][a-z0-9\\-]{1,31}" maxlength="32" value="${esc(s.id)}" placeholder="nagatoro" autocomplete="off"><small>Minúsculas, números y guiones. No se puede cambiar.</small></label>` : ""}
<label>Nombre <input name="name" required maxlength="64" value="${esc(s.name)}" placeholder="Nagatoro"></label>
<fieldset><legend>Permisos</legend>
    <label class="check"><input type="checkbox" name="can_read" value="1"${s.canRead ? " checked" : ""}> Leer saldos</label>
    <label class="check"><input type="checkbox" name="can_charge" value="1"${s.canCharge ? " checked" : ""}> Cobrar</label>
    <label class="check"><input type="checkbox" name="can_credit" value="1"${s.canCredit ? " checked" : ""}> Abonar</label>
    <label class="check"><input type="checkbox" name="can_xp" value="1"${s.canXp ? " checked" : ""}> Sumar XP</label>
</fieldset>
<label>Máximo por cobro <input name="max_charge" inputmode="numeric" pattern="[0-9]*" value="${s.maxCharge ?? ""}" placeholder="sin tope"><small>En TBC. Vacío: sin tope.</small></label>
<label>Máximo por abono <input name="max_credit" inputmode="numeric" pattern="[0-9]*" required value="${s.maxCredit ?? 0}"><small>En TBC. Con 0 no puede abonar nada aunque tenga el permiso.</small></label>
<label>Máximo de XP por vez <input name="max_xp" inputmode="numeric" pattern="[0-9]*" required value="${s.maxXp ?? 0}"><small>Con 0 no puede sumar XP aunque tenga el permiso. 1 € gastado son 100 XP.</small></label>`;
}
