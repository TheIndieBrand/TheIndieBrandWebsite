// the same badges as png, discord doesn't show svgs
import type { APIRoute, GetStaticPaths } from "astro";
import sharp from "sharp";
import { badges } from "../../lib/badges";

export const getStaticPaths = (() => badges.map((b) => ({ params: { id: b.id }, props: { svg: b.svg } }))) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ props }) => {
    const png = await sharp(Buffer.from(props.svg as string), { density: 576 }).resize(512, 512).png().toBuffer();
    return new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png" } });
};
