/**
 * Claves de API de los servicios: `tibk_` + 32 bytes aleatorios en base64url (43 caracteres).
 * Solo se guarda su SHA-256: con 256 bits de azar no hace falta un hash lento.
 */
const PREFIX = "tibk_";
export const KEY_SHAPE = /^tibk_[A-Za-z0-9_-]{43}$/;

export function newKey(): string {
    return PREFIX + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

export function hashKey(key: string): string {
    return new Bun.CryptoHasher("sha256").update(key).digest("hex");
}

/** Lo justo para reconocer una clave en el panel sin poder usarla: "tibk_Ab3x…9QzK". */
export function keyHint(key: string): string {
    return `${key.slice(0, PREFIX.length + 4)}…${key.slice(-4)}`;
}

/** Clave de la cabecera `Authorization: Bearer tibk_…`, o null si no la hay o no tiene la forma. */
export function bearerKey(header: string | null): string | null {
    const m = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
    return m && KEY_SHAPE.test(m[1]!) ? m[1]! : null;
}
