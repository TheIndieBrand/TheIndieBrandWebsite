// just enough of the stripe api with fetch. the key is never logged
import { createHmac, timingSafeEqual } from "node:crypto";

const TIMEOUT_MS = 10_000;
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
        // stripe's message can quote part of the key, keep only the error type
        if (!res.ok) throw new StripeError(res.status, `Stripe ${res.status} ${body?.error?.code ?? body?.error?.type ?? ""}`.trim());
        return body;
    }
    return {
        get: (path: string) => call("GET", path),
        post: (path: string, params: Record<string, string>) => call("POST", path, params),
    };
}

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
