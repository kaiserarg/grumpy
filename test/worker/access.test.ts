import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import app from "../../src/worker/index";
import { Person } from "./client";

/**
 * Who may use each route. A new route needs a line here, or the first test fails.
 * - anyone: no session needed
 * - person: anyone signed in
 * - member, admin, owner: at least that role in the workspace in the path; strangers get 404
 *
 * The person in `:userId` is someone else. What people may do to themselves is tested with the route.
 */
type Access = "anyone" | "person" | "member" | "admin" | "owner";
const ROUTES: Record<string, Access> = {
	"POST /api/auth/signup": "anyone",
	"POST /api/auth/login": "anyone",
	"POST /api/auth/logout": "anyone",
	"GET /api/auth/me": "person",
	"POST /api/auth/forgot": "anyone",
	"POST /api/auth/reset": "anyone",
	"POST /api/auth/confirm": "person",
	"POST /api/auth/confirm/send": "person",
	"GET /api/join/:token": "anyone",
	"POST /api/join/:token": "person",
	"POST /api/workspaces": "person",
	"PATCH /api/workspaces/:workspaceId/settings": "admin",
	"GET /api/workspaces/:workspaceId/members": "member",
	"DELETE /api/workspaces/:workspaceId/members/:userId": "admin",
	"PATCH /api/workspaces/:workspaceId/members/:userId": "owner",
	"PUT /api/workspaces/:workspaceId/owner": "owner",
	"DELETE /api/workspaces/:workspaceId": "owner",
	"GET /api/workspaces/:workspaceId/invites": "admin",
	"POST /api/workspaces/:workspaceId/invites": "admin",
	"DELETE /api/workspaces/:workspaceId/invites/:inviteId": "admin",
	"GET /api/workspaces/:workspaceId/activity": "admin",
};

const ROLES = ["member", "admin", "owner"] as const;
const list = Object.entries(ROUTES).map(([route, access]) => {
	const [method = "", path = ""] = route.split(" ");
	return { route, method, path: path.replace("/api", ""), access };
});
const inWorkspace = list.filter(({ path }) => path.includes(":workspaceId"));

/** Every other `:parameter` gets an id that doesn't exist. Bodies are empty, so nothing changes. */
const request = (person: Person, { method, path }: { method: string; path: string }, id = "x") =>
	person.call(
		method,
		path.replace(":workspaceId", id).replace(/:\w+/g, "nothing"),
		method === "GET" ? undefined : {},
	);

async function team() {
	const owner = new Person();
	const workspace = await owner.signUp("Owner");
	const people: Record<string, Person> = { owner };
	for (const role of ["admin", "member"]) {
		const person = new Person();
		await person.signUp(role);
		const me = await person.call<{ user: { id: string } }>("GET", "/auth/me");
		await env.DB.prepare(
			"INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)",
		)
			.bind(workspace, me.data.user.id, role, Date.now())
			.run();
		people[role] = person;
	}
	return { workspace, people };
}

describe("access", () => {
	it("knows every route", () => {
		const routes = app.routes
			.filter(({ method }) => method !== "ALL")
			.map(({ method, path }) => `${method} ${path}`);
		expect([...new Set(routes)].sort()).toEqual(Object.keys(ROUTES).sort());
	});

	it("needs a session, except where it says anyone", async () => {
		for (const route of list) {
			const { status } = await request(new Person(), route);
			if (route.access === "anyone") expect([route.route, status]).not.toEqual([route.route, 401]);
			else expect([route.route, status]).toEqual([route.route, 401]);
		}
	});

	it("shows strangers nothing, not even that the workspace exists", async () => {
		const { workspace } = await team();
		const stranger = new Person();
		await stranger.signUp("Stranger");
		for (const route of inWorkspace) {
			const real = await request(stranger, route, workspace);
			expect([route.route, real.status]).toEqual([route.route, 404]);
			expect(real).toEqual(await request(stranger, route, "no-such-workspace"));
		}
	});

	it("gives each role its routes and no others", async () => {
		for (const route of inWorkspace) {
			const { workspace, people } = await team();
			for (const role of ROLES) {
				const { status } = await request(people[role] as Person, route, workspace);
				const allowed = ROLES.indexOf(role) >= ROLES.indexOf(route.access as "member");
				const seen = status === 403 ? "refused" : status < 500 ? "let in" : `${status}`;
				expect([route.route, role, seen]).toEqual([
					route.route,
					role,
					allowed ? "let in" : "refused",
				]);
			}
		}
	});
});
