// plan logos. they live in the database because the deploy replaces the whole folder
import { createHash } from "node:crypto";

// the admin page shrinks them before sending
export const MAX_LOGO = 48 * 1024;

export interface Logo {
    data: string; // base64
    type: string;
    hash: string;
}

// the type comes from the bytes, never from the request. no svg: it can carry scripts
function typeOf(b: Buffer): string | null {
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
    if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
    if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
    return null;
}

export function readLogo(bytes: ArrayBuffer): Logo | string {
    const b = Buffer.from(bytes);
    if (b.length > MAX_LOGO) return "La imagen pesa demasiado.";
    const type = typeOf(b);
    if (!type) return "Eso no es una imagen PNG, JPG o WebP.";
    return { data: b.toString("base64"), type, hash: createHash("sha256").update(b).digest("hex").slice(0, 16) };
}

export const logoUrl = (siteUrl: string, planId: string, hash: string | null) => (hash ? `${siteUrl}/api/tbc/plans/${planId}/logo?v=${hash}` : null);
