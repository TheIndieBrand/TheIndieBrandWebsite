// html pieces of the /admin panel
import type { Identity } from "../auth.ts";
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

export function perms(s: ServiceRow): string {
    const p = [s.canRead && "leer", s.canCharge && "cobrar", s.canCredit && "abonar"].filter(Boolean);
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
</fieldset>
<label>Máximo por cobro <input name="max_charge" inputmode="numeric" pattern="[0-9]*" value="${s.maxCharge ?? ""}" placeholder="sin tope"><small>En TBC. Vacío: sin tope.</small></label>
<label>Máximo por abono <input name="max_credit" inputmode="numeric" pattern="[0-9]*" required value="${s.maxCredit ?? 0}"><small>En TBC. Con 0 no puede abonar nada aunque tenga el permiso.</small></label>`;
}
