export const SNOWFLAKE = /^[0-9]{17,20}$/;

export function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", "X-Robots-Tag": "noindex", ...extra },
    });
}

// for anything that depends on who is asking
export function privateJson(status: number, body: unknown, extra: Record<string, string> = {}): Response {
    return json(status, body, { "Cache-Control": "private, no-store", ...extra });
}

export function hasContentType(req: Request, type: string): boolean {
    const header = req.headers.get("content-type")?.toLowerCase() ?? "";
    return header === type || header.startsWith(`${type};`);
}
