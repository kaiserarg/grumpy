import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import app from "../../src/worker/index";
import { Person } from "./client";
import { FakeConnector } from "./fake-connector";

/**
 * Who may use each route. A new route needs a line here, or the first test fails.
 * - anyone: no session needed
 * - person: anyone signed in
 * - business: the business's admins; to everyone else the address doesn't exist
 * - member, admin, owner: at least that role in the workspace in the path; strangers get 404
 *
 * The person in `:userId` is someone else. What people may do to themselves is tested with the route.
 */
type Access = "anyone" | "person" | "business" | "member" | "admin" | "owner";
const ROUTES: Record<string, Access> = {
	"POST /api/auth/signup": "anyone",
	"POST /api/auth/login": "anyone",
	"POST /api/auth/login/code": "anyone",
	"POST /api/auth/logout": "anyone",
	"GET /api/auth/me": "person",
	"POST /api/auth/forgot": "anyone",
	"POST /api/auth/reset": "anyone",
	"POST /api/auth/reset/check": "anyone",
	"POST /api/auth/confirm": "person",
	"POST /api/auth/confirm/send": "person",
	"PATCH /api/account": "person",
	"DELETE /api/account": "person",
	"PUT /api/account/email": "person",
	"PUT /api/account/password": "person",
	"GET /api/account/export": "person",
	"GET /api/account/two-step": "person",
	"POST /api/account/two-step": "person",
	"POST /api/account/two-step/confirm": "person",
	"POST /api/account/two-step/codes": "person",
	"DELETE /api/account/two-step": "person",
	"GET /api/account/sessions": "person",
	"DELETE /api/account/sessions": "person",
	"DELETE /api/account/sessions/:id": "person",
	"POST /api/support": "anyone",
	"GET /api/admin/overview": "business",
	"GET /api/admin/people": "business",
	"GET /api/admin/people/:id": "business",
	"GET /api/admin/people/:id/activity": "business",
	"POST /api/admin/people/:id/suspend": "business",
	"POST /api/admin/people/:id/two-step-off": "business",
	"POST /api/admin/people/:id/restore": "business",
	"GET /api/admin/workspaces": "business",
	"GET /api/admin/workspaces/:id": "business",
	"GET /api/admin/workspaces/:id/activity": "business",
	"GET /api/admin/emails": "business",
	"GET /api/admin/emails/:id": "business",
	"GET /api/admin/messages": "business",
	"GET /api/admin/messages/:id": "business",
	"POST /api/admin/messages/:id/done": "business",
	"POST /api/admin/messages/:id/reopen": "business",
	"GET /api/admin/log": "business",
	"POST /api/stripe/webhook": "anyone",
	"POST /api/problems": "anyone",
	"GET /api/admin/problems": "business",
	"GET /api/admin/problems/:id": "business",
	"POST /api/admin/problems/:id/fixed": "business",
	"GET /api/connector/connect": "anyone",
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
	"GET /api/workspaces/:workspaceId/export": "owner",
	"GET /api/workspaces/:workspaceId/gate/operations": "member",
	"GET /api/workspaces/:workspaceId/gate/operations/live": "member",
	"GET /api/workspaces/:workspaceId/gate/operations/:operationId": "member",
	"GET /api/workspaces/:workspaceId/billing": "member",
	"POST /api/workspaces/:workspaceId/billing/checkout": "owner",
	"POST /api/workspaces/:workspaceId/billing/portal": "owner",
	"POST /api/workspaces/:workspaceId/billing/refresh": "owner",
	"GET /api/workspaces/:workspaceId/activity": "admin",
	"POST /api/connector/enroll": "anyone",
	"GET /api/workspaces/:workspaceId/gate/servers": "member",
	"POST /api/workspaces/:workspaceId/gate/servers": "admin",
	"POST /api/workspaces/:workspaceId/gate/servers/:id/code": "admin",
	"PATCH /api/workspaces/:workspaceId/gate/servers/:id": "admin",
	"DELETE /api/workspaces/:workspaceId/gate/servers/:id": "admin",
	"POST /api/workspaces/:workspaceId/gate/operations/:operationId/approve": "member",
	"POST /api/workspaces/:workspaceId/gate/operations/:operationId/deny": "member",
	"POST /api/workspaces/:workspaceId/gate/operations/:operationId/undo": "member",
	"GET /api/workspaces/:workspaceId/gate/alerts": "member",
	"PUT /api/workspaces/:workspaceId/gate/alerts": "member",
	"POST /api/workspaces/:workspaceId/gate/alerts/:id/test": "member",
	"DELETE /api/workspaces/:workspaceId/gate/alerts/:id": "member",
	"GET /api/workspaces/:workspaceId/gate/devices": "member",
	"POST /api/workspaces/:workspaceId/gate/devices": "member",
	"DELETE /api/workspaces/:workspaceId/gate/devices/:id": "member",
	"GET /api/workspaces/:workspaceId/gate/agents": "member",
	"POST /api/workspaces/:workspaceId/gate/agents": "admin",
	"DELETE /api/workspaces/:workspaceId/gate/agents/:id": "admin",
	"GET /api/workspaces/:workspaceId/gate/policy": "member",
	"GET /api/workspaces/:workspaceId/gate/report": "member",
	"PUT /api/workspaces/:workspaceId/gate/policy": "admin",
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

/** An owner, an admin and a member. The function makes a new workspace with the three of them. */
async function team() {
	const people = {} as Record<(typeof ROLES)[number], Person>;
	const ids: [string, string][] = [];
	for (const role of ROLES) {
		people[role] = new Person();
		await people[role].signUp(role);
		const me = await people[role].call<{ user: { id: string } }>("GET", "/auth/me");
		ids.push([role, me.data.user.id]);
	}
	const add = "INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 0)";
	const newWorkspace = async () => {
		const id = crypto.randomUUID();
		await env.DB.batch([
			env.DB.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, 'W', 0)").bind(id),
			...ids.map(([role, person]) => env.DB.prepare(add).bind(id, person, role)),
		]);
		return id;
	};
	return { people, newWorkspace };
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
			else {
				const refusal = route.access === "business" ? 404 : 401;
				expect([route.route, status]).toEqual([route.route, refusal]);
			}
		}
	});

	it("answers like an address that doesn't exist to all but the business's admins", async () => {
		const person = new Person();
		await person.signUp("Ann");
		const missing = await person.call("GET", "/no-such-page");
		for (const route of list.filter(({ access }) => access === "business")) {
			for (const someone of [person, new Person()]) {
				expect([route.route, await request(someone, route)]).toEqual([route.route, missing]);
			}
		}
	});

	it("shows strangers nothing, not even that the workspace exists", async () => {
		const { newWorkspace } = await team();
		const workspace = await newWorkspace();
		const stranger = new Person();
		await stranger.signUp("Stranger");
		for (const route of inWorkspace) {
			const real = await request(stranger, route, workspace);
			expect([route.route, real.status]).toEqual([route.route, 404]);
			expect(real).toEqual(await request(stranger, route, "no-such-workspace"));
		}
	});

	it("gives each role its routes and no others", async () => {
		const { people, newWorkspace } = await team();
		for (const route of inWorkspace) {
			const workspace = await newWorkspace();
			for (const role of ROLES) {
				const { status } = await request(people[role], route, workspace);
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

	it("refuses real ids from another workspace or person, and changes nothing there", async () => {
		const [victim, attacker] = [new Person(), new Person()];
		const victimsWorkspace = await victim.signUp("Victim");
		const workspace = await attacker.signUp("Attacker");
		await victim.call("POST", `/workspaces/${victimsWorkspace}/invites`, { role: "member" });
		const everything = async () => {
			const tables = [
				"users",
				"members",
				"invites",
				"sessions",
				"workspaces",
				"support_messages",
				"problems",
				"servers",
				"enrollments",
				"devices",
				"alerts",
				"agent_tokens",
			];
			const all = await env.DB.batch(
				tables.map((table) => env.DB.prepare(`SELECT * FROM ${table} ORDER BY rowid`)),
			);
			return all.map(({ results }) => results);
		};
		await env.DB.prepare(
			"INSERT INTO outbox (id, to_email, subject, text, created_at, next_try_at, send_before) VALUES ('victims-email', 'v@example.com', 'S', 'T', 0, 0, 0)",
		).run();
		await env.DB.prepare(
			"INSERT INTO support_messages (id, email, text, created_at) VALUES ('victims-message', 'v@example.com', 'T', 0)",
		).run();
		await env.DB.prepare(
			"INSERT INTO problems (id, source, place, message, stack, first_at, last_at) VALUES ('a-problem', 'server', 'GET /', 'M', '', 0, 0)",
		).run();
		await victim.call("POST", `/workspaces/${victimsWorkspace}/gate/servers`, { name: "Shop" });
		const { data } = await victim.call<{ user: { id: string } }>("GET", "/auth/me");
		await env.DB.prepare(
			"INSERT INTO devices (id, workspace_id, user_id, name, public_key, key_id, created_at) VALUES ('victims-device', ?, ?, 'Phone', 'x', 'x', 0)",
		)
			.bind(victimsWorkspace, data.user.id)
			.run();
		await env.DB.prepare(
			"INSERT INTO agent_tokens (id, workspace_id, name, created_by, created_at) VALUES ('victims-agent', ?, 'A', ?, 0)",
		)
			.bind(victimsWorkspace, data.user.id)
			.run();
		await env.DB.prepare(
			`INSERT INTO alerts (id, workspace_id, user_id, session_id, endpoint, p256dh, auth, origin, created_at)
			 SELECT 'victims-alert', ?, user_id, id, 'https://fcm.googleapis.com/x', 'x', 'x', 'x', 0
			 FROM sessions WHERE user_id = ? LIMIT 1`,
		)
			.bind(victimsWorkspace, data.user.id)
			.run();
		const connector = await FakeConnector.enroll(victimsWorkspace);
		const one = (sql: string, id: string) => env.DB.prepare(sql).bind(id).first<string>("id");
		/** Every parameter of a route that names something stored. A new one needs a line. */
		const ids: Record<string, string | null> = {
			":workspaceId": workspace,
			":userId": data.user.id,
			":operationId": (await connector.ask({ kind: "host.info" })).id,
			":inviteId": await one("SELECT id FROM invites WHERE workspace_id = ?", victimsWorkspace),
			"/workspaces/:workspaceId/gate/agents/:id": "victims-agent",
			"/account/sessions/:id": await one("SELECT id FROM sessions WHERE user_id = ?", data.user.id),
			"/admin/people/:id": data.user.id,
			"/admin/workspaces/:id": victimsWorkspace,
			"/admin/emails/:id": "victims-email",
			"/admin/messages/:id": "victims-message",
			"/admin/problems/:id": "a-problem",
			"/workspaces/:workspaceId/gate/servers/:id": await one(
				"SELECT id FROM servers WHERE workspace_id = ?",
				victimsWorkspace,
			),
			"/workspaces/:workspaceId/gate/devices/:id": "victims-device",
			"/workspaces/:workspaceId/gate/alerts/:id": "victims-alert",
		};
		const before = await everything();
		const targets = list.filter(
			({ path, access }) => path.replace(":workspaceId", "").includes(":") && access !== "anyone",
		);
		for (const { method, path, route } of targets) {
			if (path === "/join/:token") continue;
			// ":id" means something else in each place, so its line starts with the path up to it.
			const place = path.replace(/:id.*/, ":id");
			const address = path.replace(/:\w+/g, (name) => ids[name] ?? ids[place] ?? `no id: ${name}`);
			expect(address).not.toContain("no id");
			const body = method === "GET" ? undefined : { role: "admin" };
			expect([route, (await attacker.call(method, address, body)).status]).toEqual([route, 404]);
		}
		const takeOver = { userId: data.user.id };
		const handOver = await attacker.call("PUT", `/workspaces/${workspace}/owner`, takeOver);
		expect(handOver.status).toBe(404);
		expect(await everything()).toEqual(before);
	});
});
