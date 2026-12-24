// TBC are credited only once stripe says it's paid, by webhook or when the user comes back, whichever is first
// refunds and disputes take them back, what was already spent stays pending in /admin
// the stripe account is shared with other projects: anything without APP in its metadata is ignored
import type { createAuth } from "../auth.ts";
import type { Config } from "../config.ts";
import { discounted } from "../tbc/discounted.ts";
import { cleanCode, DISCOUNT_CODE } from "../db/discounts.ts";
import { TbcError, type Db } from "../db/index.ts";
import { hasContentType, privateJson as json, SNOWFLAKE } from "../http.ts";
import { createStripeClient, StripeError, validSignature } from "./client.ts";
import { quote, type Quote } from "./packs.ts";

const APP = "theindiebrand-web";
const SESSION_ID = /^cs_[A-Za-z0-9_]{8,100}$/;
const PAYMENT_INTENT = /^pi_[A-Za-z0-9_]{4,100}$/;
// disputes where we no longer have the money
const DISPUTE_TAKEN = new Set(["needs_response", "under_review", "lost"]);

// stripe rejects smaller charges
const MIN_CENTS = 50;
// a discounted payment page closes after this (30 min is stripe's minimum), and the code is held a bit longer
const SESSION_MS = 31 * 60 * 1000;
const RESERVE_MS = 36 * 60 * 1000;

const idOf = (v: any): string => (typeof v === "string" ? v : String(v?.id ?? ""));

export function createStripe(deps: { config: Config; auth: ReturnType<typeof createAuth>; getDb: () => Promise<Db> }) {
    const { config, auth, getDb } = deps;
    const settings = config.stripe;
    if (!settings) return null;
    const stripe = createStripeClient(settings.secretKey, settings.apiUrl);

    async function fulfil(session: any): Promise<boolean> {
        const m = session?.metadata ?? {};
        if (m.app !== APP || session.payment_status !== "paid") return false;
        const tbc = Number(m.tbc);
        const cents = Number(session.amount_total);
        const paymentIntent = idOf(session.payment_intent);
        if (
            !SESSION_ID.test(session.id) ||
            !PAYMENT_INTENT.test(paymentIntent) ||
            !SNOWFLAKE.test(m.discord_id ?? "") ||
            !Number.isSafeInteger(tbc) ||
            tbc <= 0 ||
            session.currency !== "eur" ||
            cents !== Number(m.cents)
        ) {
            throw new Error(`pago que no cuadra: ${session.id}`);
        }
        const db = await getDb();
        await db.recordPurchase({ sessionId: session.id, paymentIntent, discordId: m.discord_id, cents, tbc, discount: DISCOUNT_CODE.test(m.discount ?? "") ? m.discount : undefined });
        return true;
    }

    async function reconcile(paymentIntent: string): Promise<void> {
        if (!PAYMENT_INTENT.test(paymentIntent)) return;
        const [pi, disputes] = await Promise.all([
            stripe.get(`/v1/payment_intents/${paymentIntent}?expand[]=latest_charge`),
            stripe.get(`/v1/disputes?payment_intent=${paymentIntent}&limit=20`),
        ]);
        if (pi.metadata?.app !== APP) return;
        const taken = disputes.data.some((d: any) => DISPUTE_TAKEN.has(d.status));
        const amount = Number(pi.latest_charge?.amount ?? 0);
        const refunded = Number(pi.latest_charge?.amount_refunded ?? 0);
        const db = await getDb();
        const found = await db.settlePurchase(paymentIntent, taken ? 1 : amount > 0 ? refunded / amount : 0);
        // the refund can arrive before the payment event, the error makes stripe retry
        if (!found && (taken || refunded > 0)) throw new Error(`devolución de una compra sin registrar: ${paymentIntent}`);
    }

    async function checkout(req: Request): Promise<Response> {
        if (req.headers.get("origin") !== config.siteUrl) return json(403, { error: "origen no permitido" });
        if (!hasContentType(req, "application/json")) return json(400, { error: "se esperaba JSON" });
        const who = await auth.requireIdentity(req);
        if (who instanceof Response) return who;
        const body = await req.json().catch(() => null);
        const q = quote(body);
        if (!q) return json(400, { error: "cantidad no válida" });
        // without a database it couldn't be credited, better not to charge
        const db = await getDb();
        await db.upsertUser(who.id);
        const code = cleanCode((body as Record<string, unknown>).code);
        if (!code) return json(200, { url: (await createSession(who.id, q)).url });
        try {
            return await discountedCheckout(db, who.id, q, code);
        } catch (e) {
            if (!(e instanceof TbcError)) throw e;
            return json(409, { error: e.message, code: e.code });
        }
    }

    // the code is held while they pay, and starting again closes the previous payment page: it can't be used twice
    async function discountedCheckout(db: Db, user: string, q: Quote, code: string): Promise<Response> {
        const { discount, own } = await db.discounts.check(code, user, "tbc");
        const cents = discounted(q.cents, discount.percent);
        if (cents < MIN_CENTS) throw new TbcError("discount", "Con ese código el pago es demasiado pequeño. Elige una cantidad mayor.");
        if (own && SESSION_ID.test(own) && !(await closeSession(own))) throw new TbcError("discount", "Ya has usado ese código.");

        const token = crypto.randomUUID();
        await db.discounts.reserve(code, user, token, new Date(Date.now() + RESERVE_MS));
        let session: any;
        try {
            session = await createSession(user, { cents, tbc: q.tbc }, discount);
        } catch (e) {
            await db.discounts.release(code, user, token);
            throw e;
        }
        if (!(await db.discounts.attach(code, user, token, session.id))) {
            await closeSession(session.id);
            throw new TbcError("discount", "Ya hay otro pago abierto con ese código.");
        }
        return json(200, { url: session.url });
    }

    // false if it was already paid
    async function closeSession(id: string): Promise<boolean> {
        try {
            await stripe.post(`/v1/checkout/sessions/${id}/expire`, {});
            return true;
        } catch (e) {
            if (!(e instanceof StripeError) || e.status >= 500) throw e;
            return (await stripe.get(`/v1/checkout/sessions/${id}`)).status === "expired";
        }
    }

    async function createSession(user: string, q: Quote, discount?: { code: string; percent: number }): Promise<any> {
        const metadata = { app: APP, discord_id: user, tbc: String(q.tbc), cents: String(q.cents), ...(discount ? { discount: discount.code } : {}) };
        const amount = `${q.tbc.toLocaleString("es-ES", { useGrouping: "always" } as Intl.NumberFormatOptions)} TBC`;
        return stripe.post("/v1/checkout/sessions", {
            mode: "payment",
            locale: "es",
            "line_items[0][quantity]": "1",
            "line_items[0][price_data][currency]": "eur",
            "line_items[0][price_data][unit_amount]": String(q.cents),
            "line_items[0][price_data][product_data][name]": discount ? `${amount} (${discount.code}, −${discount.percent} %)` : amount,
            ...(discount ? { expires_at: String(Math.floor((Date.now() + SESSION_MS) / 1000)) } : {}),
            success_url: `${config.siteUrl}/perfil/?compra={CHECKOUT_SESSION_ID}`,
            cancel_url: `${config.siteUrl}/perfil/#comprar`,
            // also on the payment, to recognize it in a refund
            ...Object.fromEntries(Object.entries(metadata).flatMap(([k, v]) => [[`metadata[${k}]`, v], [`payment_intent_data[metadata][${k}]`, v]])),
        });
    }

    async function purchase(req: Request, id: string): Promise<Response> {
        const who = await auth.requireIdentity(req);
        if (who instanceof Response) return who;
        if (!SESSION_ID.test(id)) return json(404, { error: "No encontrado" });
        let session: any;
        try {
            session = await stripe.get(`/v1/checkout/sessions/${id}`);
        } catch (e) {
            if (e instanceof StripeError && e.status === 404) return json(404, { error: "No encontrado" });
            throw e;
        }
        if (session.metadata?.app !== APP || session.metadata.discord_id !== who.id) return json(404, { error: "No encontrado" });
        return json(200, { done: await fulfil(session), tbc: Number(session.metadata.tbc) });
    }

    async function webhook(req: Request): Promise<Response> {
        if (!settings!.webhookSecret) return json(503, { error: "sin configurar" });
        const body = await req.text();
        if (!validSignature(body, req.headers.get("stripe-signature"), settings!.webhookSecret)) return json(400, { error: "firma no válida" });
        const event = JSON.parse(body);
        const object = event.data?.object;
        switch (event.type) {
            case "checkout.session.completed":
            case "checkout.session.async_payment_succeeded":
                await fulfil(object);
                break;
            case "charge.refunded":
            case "refund.failed":
            case "charge.dispute.created":
            case "charge.dispute.closed":
                await reconcile(idOf(object?.payment_intent));
                break;
        }
        return json(200, { received: true });
    }

    return async function handle(req: Request, pathname: string): Promise<Response> {
        try {
            if (req.method === "POST" && pathname === "/api/stripe/checkout") return await checkout(req);
            if (req.method === "POST" && pathname === "/api/stripe/webhook") return await webhook(req);
            const m = /^\/api\/stripe\/purchases\/([^/]+)$/.exec(pathname);
            if (req.method === "GET" && m) return await purchase(req, m[1]!);
            return json(404, { error: "No encontrado" });
        } catch (e) {
            // drizzle errors carry the query data, only log the postgres one
            const err = ((e as any)?.cause ?? e) as Error;
            console.error(`[stripe] ${req.method} ${pathname}: ${String(err?.message ?? err).split("\n")[0]!.slice(0, 200)}`);
            return json(503, { error: "el pago no está disponible ahora mismo" });
        }
    };
}
