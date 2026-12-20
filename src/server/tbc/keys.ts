// only the SHA-256 is stored
const PREFIX = "tibk_";
export const KEY_SHAPE = /^tibk_[A-Za-z0-9_-]{43}$/;

export function newKey(): string {
    return PREFIX + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

export function hashKey(key: string): string {
    return new Bun.CryptoHasher("sha256").update(key).digest("hex");
}

export function keyHint(key: string): string {
    return `${key.slice(0, PREFIX.length + 4)}…${key.slice(-4)}`;
}

export function bearerKey(header: string | null): string | null {
    const m = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
    return m && KEY_SHAPE.test(m[1]!) ? m[1]! : null;
}
