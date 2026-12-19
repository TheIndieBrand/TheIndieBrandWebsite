/** Lo justo de la API de Stripe, con fetch: no hace falta su SDK. Nunca se registra la clave. */
import { createHmac, timingSafeEqual } from "node:crypto";

const TIMEOUT_MS = 10_000;
/** Antigüedad máxima de un aviso firmado, como el SDK oficial. */
const TOLERANCE_S = 300;

export class StripeError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
        this.name = "StripeError";
    }
}

export function createStripeClient(secretKey: string, apiUrl = "https://api.stripe.com") {
    async function call(method: "GET" | "POST", path: string, params?: Record<string, string>): Promise<any> {
        const res = await fetch(`${apiUrl}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${secretKey}`,
                ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
            },
            body: params ? new URLSearchParams(params).toString() : undefined,
            redirect: "error",
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const body: any = await res.json().catch(() => null);
        // El mensaje de Stripe puede citar parte de la clave: solo se guarda el tipo de error.
        if (!res.ok) throw new StripeError(res.status, `Stripe ${res.status} ${body?.error?.code ?? body?.error?.type ?? ""}`.trim());
        return body;
    }
    return {
        get: (path: string) => call("GET", path),
        post: (path: string, params: Record<string, string>) => call("POST", path, params),
    };
}

/** Comprueba la cabecera `Stripe-Signature` sobre el cuerpo tal como llegó. */
export function validSignature(body: string, header: string | null, secret: string, now = Date.now()): boolean {
    let t = "";
    const v1: string[] = [];
    for (const part of (header ?? "").split(",")) {
        const i = part.indexOf("=");
        const k = part.slice(0, i).trim();
        if (k === "t") t = part.slice(i + 1);
        else if (k === "v1") v1.push(part.slice(i + 1));
    }
    if (!/^[0-9]{1,12}$/.test(t) || Math.abs(now / 1000 - Number(t)) > TOLERANCE_S) return false;
    const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest();
    return v1.some((s) => /^[0-9a-f]{64}$/.test(s) && timingSafeEqual(Buffer.from(s, "hex"), expected));
}
