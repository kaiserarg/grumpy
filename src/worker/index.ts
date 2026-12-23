import { env, exports } from "cloudflare:workers";
import { settings } from "../game/settings.ts";
import { newCode, readCode } from "./codes.ts";

export { Directory } from "./directory.ts";
export { Room } from "./room.ts";

const json = (data: unknown, status = 200): Response =>
	Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

async function createRoom(request: Request): Promise<Response> {
	const who = request.headers.get("CF-Connecting-IP") ?? "local";
	if (!(await env.CREATE_LIMIT.limit({ key: who })).success) {
		return json({ error: "That's a lot of rooms. Try again in a minute." }, 429);
	}
	const body = await request.json<{ public?: unknown }>().catch(() => null);
	const wantsPublic = body?.public === true;
	if (wantsPublic && !settings.features.publicRooms) {
		return json({ error: "Public rooms are off." }, 403);
	}
	for (let tries = 0; tries < 20; tries++) {
		const code = newCode();
		if (await exports.Room.getByName(code).create(code, wantsPublic ? "public" : "private")) {
			return json({ code }, 201);
		}
	}
	return json({ error: "Couldn't find a free room. Try again." }, 503);
}

export default {
	async fetch(request) {
		const { pathname } = new URL(request.url);
		if (pathname === "/api/rooms") {
			if (request.method === "POST") {
				return createRoom(request);
			}
			if (request.method !== "GET") {
				return json({ error: "Not allowed" }, 405);
			}
			const rooms = settings.features.publicRooms
				? await exports.Directory.getByName("public").list()
				: [];
			return json({ rooms });
		}
		const match = /^\/api\/rooms\/([^/]+)(\/ws)?$/.exec(pathname);
		const code = match && readCode(match[1]);
		if (!code) {
			return json({ error: "Not found" }, 404);
		}
		const room = exports.Room.getByName(code);
		if (match[2]) {
			return room.fetch(request);
		}
		return (await room.exists()) ? json({ code }) : json({ error: "No such room" }, 404);
	},
} satisfies ExportedHandler<Env>;
