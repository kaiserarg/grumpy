import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { workspaceInput } from "../../src/shared/schemas";
import app from "../../src/worker/index";
import { Person } from "./client";

const RAW = ["", "{", "null", "[]", '"text"', "1e999", '{"__proto__":{"role":"owner"}}'];
const ODD = [null, 0, 1e308, true, [], {}, "", "\0", "\ud800", "a\0b", "💥", "x".repeat(5000)];
/** Every field that any request has, with something that is fine. */
const FINE: Record<string, unknown> = {
	name: "Ann",
	workspace: "W",
	email: "someone-new@example.com",
	password: "correct horse battery",
	current: "correct horse battery",
	text: "Hello",
	role: "member",
	singleUse: true,
	userId: "nobody",
	token: "f".repeat(64),
	code: "123456",
	plan: "solo",
	interval: "month",
	policy: { version: 1, rules: [] },
};
const bodies = [
	...RAW,
	...ODD.map((odd) =>
		JSON.stringify(Object.fromEntries(Object.keys(FINE).map((key) => [key, odd]))),
	),
	...Object.keys(FINE).flatMap((key) =>
		["a\0b", "\ud800"].map((odd) => JSON.stringify({ ...FINE, [key]: odd })),
	),
];
const IDS = ["%00", "%ED%A0%80", "%", "..%2F..", "'; DROP TABLE users; --", "💥", "x".repeat(2000)];
const QUERIES = ["before", "page", "q", "show", "sort"].flatMap((name) =>
	["%00", "%", "-1", "0.5", "1e999"].map((value) => `?${name}=${value}`),
);

const routes = [
	...new Map(
		app.routes
			.filter(({ method }) => method !== "ALL")
			.map((route) => [`${route.method} ${route.path}`, route]),
	),
];

let calls = 0;
async function send(person: Person, method: string, path: string, body?: string) {
	const response = await exports.default!.fetch(`https://app.test${path}`, {
		method,
		body,
		headers: {
			cookie: person.cookie,
			origin: "https://app.test",
			"content-type": "application/json",
			// Another address each time, so the limits on tries don't hide anything.
			"cf-connecting-ip": `10.8.${calls >> 8}.${calls++ & 255}`,
		},
	});
	await response.body?.cancel();
	return response.status;
}

const boss = new Person();
let bossWorkspace = "";
beforeAll(async () => {
	bossWorkspace = await boss.signUp("Boss", { email: "boss@example.com" });
	await env.DB.prepare("UPDATE users SET confirmed_email = email").run();
});

// One test for each route, so the time limit doesn't get tighter with every route that is added.
it.each(routes)(
	"no request makes the API answer 500: %s",
	async (_, { method, path }) => {
		let person = boss;
		let workspace = bossWorkspace;
		if (!path.includes("/admin")) {
			// Someone new for each route: a few of the requests are fine, and delete the account.
			person = new Person();
			workspace = await person.signUp("Ann");
		}
		const broken: string[] = [];
		const at = path.replace(":workspaceId", workspace);
		const check = async (address: string, body?: string) => {
			const status = await send(person, method, address, body);
			if (status >= 500) broken.push(`${status}: ${address.slice(0, 120)} ${body?.slice(0, 200)}`);
		};
		if (path.includes(":")) {
			for (const id of IDS)
				await check(path.replace(/:\w+/g, id), method === "GET" ? undefined : "{}");
			if (at.includes(":")) {
				for (const id of IDS)
					await check(at.replace(/:\w+/g, id), method === "GET" ? undefined : "{}");
			}
		}
		const address = at.replace(/:\w+/g, "nothing");
		if (method === "GET") for (const query of QUERIES) await check(address + query);
		else for (const body of bodies) await check(address, body);
		expect(broken).toEqual([]);
	},
	60_000,
);

it("names are visible, on one line, and not a link", () => {
	const name = (text: string) => workspaceInput.safeParse({ name: text }).data?.name;
	expect(name("  Ann\n\tCo ")).toBe("Ann Co");
	expect(name("Zoë O’Neil 👩‍👩‍👧")).toBe("Zoë O’Neil 👩‍👩‍👧");
	expect(name("می‌خواهم")).toBe("می‌خواهم");
	expect(name("Booking.com")).toBe("Booking.com");
	expect(name("Ann \u202Eevil\u2066")).toBe("Ann evil");
	for (const bad of ["", " \n", "\u200B", "\u200D\u2060", "\u3164", "\0", "\ud800"]) {
		expect([bad, name(bad)]).toEqual([bad, undefined]);
	}
	for (const link of ["Win at https://evil.test", "HTTP://evil.test", "see www.evil.test"]) {
		expect([link, name(link)]).toEqual([link, undefined]);
	}
});
