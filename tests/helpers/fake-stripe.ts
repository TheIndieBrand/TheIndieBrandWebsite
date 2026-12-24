// fake stripe, only for tests and `bun run local` (its /pay/<session> is the payment page)
import { createHmac } from "node:crypto";

export interface FakeStripe {
    url: string;
    created: URLSearchParams[];
    sessions: Map<string, any>;
    payments: Map<string, any>;
    disputes: { payment_intent: string; status: string }[];
    pay(sessionId: string): any;
    stop(): void;
}

export function sign(body: string, secret: string, t = Math.floor(Date.now() / 1000)): string {
    return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

function payPage(s: any): string {
    const euros = (s.amount_total / 100).toLocaleString("es-ES", { style: "currency", currency: "EUR" });
    return `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Pago simulado</title>
<style>body{font:18px/1.5 system-ui;max-width:26rem;margin:15vh auto;padding:0 1.5rem;color:#17160f;background:#f7f6f2}h1{font-size:1.75rem}
button{font:inherit;padding:.6rem 1.2rem;border:0;border-radius:6px;background:#17160f;color:#fff;cursor:pointer}a{margin-left:1rem;color:inherit}</style>
<h1>Pago simulado</h1><p>${Bun.escapeHTML(s.name)} por ${euros}. Esto no es Stripe y no se cobra nada.</p>
<form method="post"><button>Pagar ${euros}</button><a href="${Bun.escapeHTML(s.cancel_url)}">Cancelar</a></form></html>`;
}

export function startFakeStripe(secretKey: string): FakeStripe {
    const created: URLSearchParams[] = [];
    const sessions = new Map<string, any>();
    const payments = new Map<string, any>();
    const disputes: FakeStripe["disputes"] = [];
    const notFound = () => Response.json({ error: { type: "invalid_request_error", code: "resource_missing" } }, { status: 404 });
    const meta = (p: URLSearchParams, prefix: string) =>
        Object.fromEntries([...p].filter(([k]) => k.startsWith(`${prefix}[`)).map(([k, v]) => [k.slice(prefix.length + 1, -1), v]));

    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req): Promise<Response> {
            const pay = /^\/pay\/(\w+)$/.exec(new URL(req.url).pathname);
            if (pay) {
                const s = sessions.get(pay[1]!);
                if (!s || s.status === "expired") return new Response("Este pago ya no existe: vuelve a la web y empieza otro.", { status: 404 });
                if (req.method === "POST") {
                    this_.pay(s.id);
                    return Response.redirect(s.success_url.replace("{CHECKOUT_SESSION_ID}", s.id), 303);
                }
                return new Response(payPage(s), { headers: { "Content-Type": "text/html; charset=utf-8" } });
            }
            if (req.headers.get("authorization") !== `Bearer ${secretKey}`) return Response.json({ error: { type: "invalid_request_error" } }, { status: 401 });
            const url = new URL(req.url);
            if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
                const p = new URLSearchParams(await req.text());
                created.push(p);
                const n = crypto.randomUUID().replaceAll("-", ""); // random so local purchases survive a restart
                const amount = Number(p.get("line_items[0][price_data][unit_amount]"));
                const s = {
                    id: `cs_test_${n}`,
                    url: `http://localhost:${server.port}/pay/cs_test_${n}`,
                    success_url: p.get("success_url")!,
                    cancel_url: p.get("cancel_url")!,
                    name: p.get("line_items[0][price_data][product_data][name]")!,
                    status: "open",
                    payment_status: "unpaid",
                    payment_intent: null,
                    amount_total: amount,
                    currency: p.get("line_items[0][price_data][currency]"),
                    metadata: meta(p, "metadata"),
                };
                sessions.set(s.id, s);
                payments.set(`pi_${n}`, { id: `pi_${n}`, metadata: meta(p, "payment_intent_data[metadata]"), latest_charge: { amount, amount_refunded: 0 } });
                return Response.json(s);
            }
            const closing = /^\/v1\/checkout\/sessions\/(\w+)\/expire$/.exec(url.pathname);
            if (closing) {
                const s = sessions.get(closing[1]!);
                if (!s) return notFound();
                if (s.status !== "open") return Response.json({ error: { type: "invalid_request_error" } }, { status: 400 });
                s.status = "expired";
                return Response.json(s);
            }
            let m = /^\/v1\/checkout\/sessions\/(\w+)$/.exec(url.pathname);
            if (m) return sessions.has(m[1]!) ? Response.json(sessions.get(m[1]!)) : notFound();
            m = /^\/v1\/payment_intents\/(\w+)$/.exec(url.pathname);
            if (m) return payments.has(m[1]!) ? Response.json(payments.get(m[1]!)) : notFound();
            if (url.pathname === "/v1/disputes") {
                return Response.json({ data: disputes.filter((d) => d.payment_intent === url.searchParams.get("payment_intent")) });
            }
            return notFound();
        },
    });
    const this_: FakeStripe = {
        url: `http://127.0.0.1:${server.port}`,
        created,
        sessions,
        payments,
        disputes,
        pay(id) {
            const s = sessions.get(id);
            s.status = "complete";
            s.payment_status = "paid";
            s.payment_intent = id.replace("cs_test_", "pi_");
            return s;
        },
        stop: () => server.stop(true),
    };
    return this_;
}
