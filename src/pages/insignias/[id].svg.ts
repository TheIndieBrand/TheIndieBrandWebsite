import type { APIRoute, GetStaticPaths } from "astro";
import { badges } from "../../lib/badges";

export const getStaticPaths = (() => badges.map((b) => ({ params: { id: b.id }, props: { svg: b.svg } }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ props }) => new Response(props.svg as string, { headers: { "Content-Type": "image/svg+xml" } });
