import type { Page } from "playwright/test";
import type { Json } from "../../src/gate/canonical";
import type { Approval, Plan, Preview } from "../../src/gate/messages";
import type { Operation } from "../../src/gate/operations";
import type { OperationRecord, Server } from "../../src/gate/records";
import { hashOf, keyId, type Signed, verify } from "../../src/gate/sign";
import { expect, inspect, menu, type Person, test } from "./people";

/**
 * The approval screens against a stand-in for the gate's API, so that each state can be shown at will.
 * The way through a real server is in test/path.
 */
const SERVER = "srv_1";
const update: Operation = {
	kind: "database.update",
	database: "shop",
	table: { schema: "public", name: "orders" },
	where: [{ column: "status", is: "=", value: "pending" }],
	set: { status: "cancelled" },
};
const order = (id: number, status: string) => [
	String(id),
	String(1 + (id % 50)),
	status,
	"12.50",
	null,
];
const orders = (count: number, more = 0): Preview => ({
	type: "rows",
	table: "public.orders",
	columns: ["id", "customer_id", "status", "total", "paid_at"],
	key: ["id"],
	changes: Array.from({ length: count }, (_, n) => ({
		before: order(n + 1, "pending"),
		after: order(n + 1, "cancelled"),
	})),
	more,
});

async function waiting(id: string, change: Partial<Plan> = {}): Promise<OperationRecord> {
	const now = Date.now();
	const plan: Plan = {
		v: 1,
		operationId: id,
		serverId: SERVER,
		operation: update,
		policyHash: "0".repeat(64),
		decision: {
			outcome: "approve",
			critical: false,
			reason: "Changes wait for a person",
			ruleId: null,
		},
		summary: "Change 37 rows in shop/public.orders",
		preview: orders(37),
		before: "a".repeat(64),
		after: "b".repeat(64),
		rows: 37,
		undoable: true,
		createdAt: now,
		...change,
	};
	return {
		id,
		serverId: SERVER,
		serverName: "shop-1",
		askedBy: "Claude Code",
		operation: plan.operation,
		state: "waiting",
		summary: plan.summary,
		plan,
		planHash: await hashOf(plan as unknown as Json),
		answer: null,
		decidedBy: null,
		undoable: plan.undoable,
		undoneBy: null,
		undoes: null,
		createdAt: now,
		updatedAt: now,
	};
}

const write = (before: string | null, after: string): Partial<Plan> => ({
	operation: { kind: "file.write", path: "/srv/shop/app.conf", content: after },
	summary: "Write /srv/shop/app.conf",
	preview: { type: "file", path: "/srv/shop/app.conf", before, after, mode: "0644" },
	before: before === null ? null : "a".repeat(64),
	rows: null,
});

/** Answers in place of the gate, and keeps what the page sends. */
async function fakeGate({ page, workspaceId }: Person, records: OperationRecord[]) {
	const gate = {
		records: new Map(records.map((record) => [record.id, record])),
		online: [SERVER],
		trusted: [] as string[],
		paired: [] as string[],
		paused: false,
		publicKey: "",
		sent: [] as { path: string; body: { approval?: Signed<Approval> } | null }[],
		/** Tells the page about a change, as the service does: without the plan. */
		change: (_record: OperationRecord) => {},
		/** Gives this browser a key, and says who knows it. */
		async pair({ trusted = true } = {}) {
			const { user } = await (await page.request.get("/api/auth/me")).json();
			await page.goto("/account");
			const publicKey = await page.evaluate(async (place) => {
				const algorithm = { name: "ECDSA", namedCurve: "P-256" };
				const pair = await crypto.subtle.generateKey(algorithm, false, ["sign", "verify"]);
				const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
				const publicKey = btoa(String.fromCharCode(...new Uint8Array(raw)))
					.replaceAll("+", "-")
					.replaceAll("/", "_")
					.replaceAll("=", "");
				await new Promise<void>((resolve, reject) => {
					const opening = indexedDB.open("approval-device", 1);
					opening.onupgradeneeded = () => opening.result.createObjectStore("keys");
					opening.onsuccess = () => {
						const work = opening.result.transaction("keys", "readwrite");
						work.objectStore("keys").put({ privateKey: pair.privateKey, publicKey }, place);
						work.oncomplete = () => resolve();
						work.onabort = () => reject(work.error);
						opening.result.close();
					};
				});
				return publicKey;
			}, `${workspaceId}/${user.id}`);
			gate.publicKey = publicKey;
			gate.paired.push(await keyId(publicKey));
			if (trusted) gate.trusted.push(await keyId(publicKey));
			return publicKey;
		},
		open: (id: string) => page.goto(`/w/${workspaceId}/approvals/${id}`),
	};
	const base = `/api/workspaces/${workspaceId}/gate`;
	await page.routeWebSocket(`**${base}/operations/live`, (socket) => {
		socket.onMessage((message) => {
			if (message === "ping") socket.send("pong");
		});
		socket.send(JSON.stringify({ online: gate.online }));
		gate.change = (record) => {
			gate.records.set(record.id, record);
			socket.send(JSON.stringify({ operation: { ...record, plan: null } }));
		};
	});
	await page.route(`**${base}/**`, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const path = url.pathname.slice(base.length);
		const [, id, action] = path.match(/^\/operations\/([^/]+)\/?(.*)$/) ?? [];
		if (path === "/servers") {
			const server: Server = {
				id: SERVER,
				name: "shop-1",
				online: gate.online.includes(SERVER),
				inPlan: true,
				enrolledAt: 1,
				lastSeenAt: 1,
				about: {
					hostname: "shop-1",
					version: "0.1.0",
					policyHash: "0".repeat(64),
					policy: { version: 1, rules: [] },
					databases: ["shop"],
					devices: gate.trusted,
					paused: gate.paused,
				},
				policy: null,
			};
			return route.fulfill({ json: { servers: [server] } });
		}
		if (path === "/devices") {
			const devices = gate.paired.map((key) => ({
				id: key,
				key,
				publicKey: gate.publicKey,
				name: "Phone",
				person: "Ann",
				mine: true,
				createdAt: 1,
			}));
			return route.fulfill({ json: { devices } });
		}
		if (path === "/operations") {
			const states = url.searchParams.get("state")?.split(",") ?? [];
			const operations = [...gate.records.values()]
				.filter(({ state }) => !states.length || states.includes(state))
				.map((record) => ({ ...record, plan: null }));
			return route.fulfill({ json: { operations, more: false } });
		}
		const record = gate.records.get(id ?? "");
		if (!record) return route.fulfill({ status: 404, json: { error: "Not found" } });
		if (request.method() === "POST") {
			gate.sent.push({ path, body: request.postDataJSON() });
			const state = action === "approve" ? "approved" : "denied";
			gate.records.set(record.id, { ...record, state, decidedBy: "Ann", updatedAt: Date.now() });
		}
		return route.fulfill({ json: { operation: gate.records.get(record.id) } });
	});
	return gate;
}

const approve = (page: Page) => page.getByRole("button", { name: "Approve", exact: true });

test("someone finds a change, reads all of it, and approves exactly that", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page } = ann;
	const record = await waiting("op_1");
	const gate = await fakeGate(ann, []);
	const publicKey = await gate.pair();
	await page.goto(`/w/${ann.workspaceId}`);
	await menu(page, "Approvals");
	await expect(page.getByText("Nothing waits for you")).toBeVisible();
	gate.change(record);
	await expect(page.getByText("asked by Claude Code")).toBeVisible();
	await page.getByRole("link", { name: "Change 37 rows in shop/public.orders" }).click();

	await expect(page.getByRole("heading", { level: 2 })).toHaveText(record.summary);
	await expect(page.getByText("Can be undone.")).toBeVisible();
	await expect(page.locator("del")).toHaveCount(37);
	await expect(page.locator("ins")).toHaveCount(37);
	await expect(page.locator("ins").first()).toHaveText("+After: cancelled");
	expect(gate.sent).toEqual([]);

	await approve(page).click();
	await expect(page.getByText("Approved by Ann.")).toBeInViewport();
	expect(gate.sent.map(({ path }) => path)).toEqual(["/operations/op_1/approve"]);
	const approval = gate.sent[0]?.body?.approval as Signed<Approval>;
	expect(approval.body.planHash).toBe(record.planHash);
	expect(await verify("approval", approval, publicKey)).toBe(true);

	gate.change({ ...record, state: "done", decidedBy: "Ann", updatedAt: Date.now() + 1000 });
	await expect(page.getByText("Done. Approved by Ann.")).toBeVisible();
	await expect(page.getByRole("button", { name: /^Undo/ })).toBeVisible();
});

test("the list and each end of a change are readable by everyone", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const gate = await fakeGate(ann, [
		await waiting("op_1", small),
		{ ...(await waiting("op_2", small)), state: "done", decidedBy: "Ann" },
	]);
	await gate.pair();
	await ann.page.goto(`/w/${ann.workspaceId}/approvals`);
	await expect(ann.page.getByText("asked by Claude Code")).toBeVisible();
	await inspect(ann.page, "Approvals");
	await gate.open("op_1");
	await expect(approve(ann.page)).toBeEnabled();
	await inspect(ann.page, "Approval");
	await gate.open("op_2");
	await expect(ann.page.getByRole("button", { name: /^Undo/ })).toBeVisible();
	await inspect(ann.page, "Operation");
});

test("opening a link, Enter and denying never approve", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const gate = await fakeGate(ann, [await waiting("op_1")]);
	await gate.pair();
	await gate.open("op_1");
	await expect(approve(ann.page)).toBeEnabled();
	await expect(approve(ann.page)).not.toBeFocused();
	await ann.page.keyboard.press("Enter");
	await ann.page.keyboard.press("Space");
	expect(gate.sent).toEqual([]);
	await ann.page.getByRole("button", { name: "Deny" }).click();
	await expect(ann.page.getByText("Denied by Ann.")).toBeVisible();
	await expect(approve(ann.page)).toHaveCount(0);
	expect(gate.sent.map(({ path }) => path)).toEqual(["/operations/op_1/deny"]);
	await ann.page.getByRole("link", { name: "All approvals" }).click();
	await expect(ann.page.getByText("Nothing waits for you")).toBeVisible();
});

test("rows that aren't shown are counted, and have to be accepted first", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const gate = await fakeGate(ann, [
		await waiting("op_1", { preview: orders(20, 17) }),
		// The server counted more than it describes.
		await waiting("op_2", { preview: orders(20) }),
	]);
	await gate.pair();
	for (const [id, gap] of [
		["op_1", "17 more rows not shown."],
		["op_2", "The server counted 37 rows, but describes 20."],
	] as const) {
		await gate.open(id);
		await expect(ann.page.getByText(gap)).toBeVisible();
		await expect(approve(ann.page)).toBeDisabled();
		await ann.page.getByRole("checkbox", { name: /haven't seen all/ }).click();
		await expect(approve(ann.page)).toBeEnabled();
	}
	await inspect(ann.page, "Approval");
});

test("a file shows its changed lines, and a long one only counts as read when it is open", async ({
	meet,
}) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const file = Array.from({ length: 60 }, (_, n) => `setting_${n + 1} = ${n}\n`).join("");
	const changed = file.replace("setting_30 = 29", "setting_30 = 300 ");
	const long = Array.from({ length: 1000 }, (_, n) => `line ${n}\n`).join("");
	const gate = await fakeGate(ann, [
		await waiting("op_1", write(file, changed)),
		await waiting("op_2", write(null, long)),
	]);
	await gate.pair();
	const { page } = ann;
	await gate.open("op_1");
	await expect(page.locator("[data-line=removed]")).toHaveText(/Removed: setting_30 = 29/);
	await expect(page.locator("[data-line=added]")).toHaveText(/Added: setting_30 = 300.*1 space/);
	await expect(page.locator("[data-line=same]")).toHaveCount(6);
	await expect(approve(page)).toBeEnabled();
	await inspect(page, "Approval");
	await page.getByRole("button", { name: "Show 26 unchanged lines" }).click();
	await expect(page.locator("[data-line=same]")).toHaveCount(32);

	await gate.open("op_2");
	await expect(page.getByText("New file: 0 lines removed, 1,000 lines added")).toBeVisible();
	await expect(approve(page)).toBeDisabled();
	await page.getByRole("button", { name: "Show the last 600 lines" }).click();
	await expect(page.locator("[data-line=added]")).toHaveCount(1000);
	await expect(approve(page)).toBeEnabled();
});

test("hidden characters are named, and never pass unnoticed", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const gate = await fakeGate(ann, [
		await waiting("op_1", {
			...write("allow = ann\n", "allow = ann\u202e,eve\u200b\n"),
			summary: "Write /srv/shop/\u202eapp.conf",
		}),
	]);
	await gate.pair();
	await gate.open("op_1");
	const { page } = ann;
	await expect(page.getByRole("heading", { level: 2 })).toHaveText(
		"Write /srv/shop/U+202Eapp.conf",
	);
	await expect(page.locator("[data-line=added]")).toContainText("annU+202E,eveU+200B");
	await expect(
		page.getByText("Contains characters that can't be seen.", { exact: true }),
	).toBeVisible();
	await expect(approve(page)).toBeDisabled();
	await page.getByRole("checkbox", { name: /characters that can't be seen/ }).click();
	await expect(approve(page)).toBeEnabled();
	await inspect(page, "Approval");
});

test("what the server hid is pointed out, and accepted when it would be written", async ({
	meet,
}) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const hidden = "key = [hidden 1: looks like a password]\n";
	const undo = { kind: "undo", operationId: "op_0" } as const;
	const gate = await fakeGate(ann, [
		await waiting("op_1", write(hidden, "key = none\n")),
		await waiting("op_2", { ...write("key = none\n", hidden), operation: undo }),
	]);
	await gate.pair();
	await gate.open("op_1");
	await expect(ann.page.getByText("Contains hidden parts.")).toBeVisible();
	await expect(approve(ann.page)).toBeEnabled();
	await gate.open("op_2");
	await expect(ann.page.getByText("Contains hidden parts.")).toBeVisible();
	await expect(approve(ann.page)).toBeDisabled();
	await inspect(ann.page, "Approval");
});

test("a query that waits shows itself, and says that nothing changes", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const sql = "SELECT email FROM customers\nWHERE id < 10";
	const gate = await fakeGate(ann, [
		await waiting("op_1", {
			operation: { kind: "database.read", database: "shop", sql },
			summary: "Read rows. Nothing changes",
			preview: { type: "look" },
			before: null,
			after: null,
			rows: null,
			undoable: false,
		}),
	]);
	await gate.pair();
	await gate.open("op_1");
	await expect(ann.page.getByText("SELECT email FROM customers")).toBeVisible();
	await expect(ann.page.getByText("The agent gets to read the answer.")).toBeVisible();
	await expect(ann.page.getByText("Can't be undone.")).toHaveCount(0);
	await expect(approve(ann.page)).toBeEnabled();
	await inspect(ann.page, "Approval");
});

const blocked = async (page: Page, title: string) => {
	await expect(page.getByRole("heading", { name: title })).toBeVisible();
	await expect(approve(page)).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Deny" })).toBeEnabled();
};
const small = { preview: orders(3), rows: 3 };

test("a browser that isn't paired or trusted says what to do, and goes on after that", async ({
	meet,
}) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page } = ann;
	const gate = await fakeGate(ann, [await waiting("op_1", small)]);
	await gate.open("op_1");
	await blocked(page, "This browser can't approve yet");
	await expect(page.getByRole("link", { name: "Pair this browser" })).toBeVisible();

	const publicKey = await gate.pair({ trusted: false });
	await gate.open("op_1");
	await blocked(page, "The server doesn't trust this browser yet");
	await expect(page.getByText(`sudo airlock devices accept ${publicKey}`)).toBeVisible();
	await inspect(page, "Approval");
	// Accepted on the server, the page goes on by itself.
	gate.trusted.push(...gate.paired);
	await expect(approve(page)).toBeEnabled({ timeout: 15_000 });
});

test("a paused or offline server and a critical change can't be approved here", async ({
	meet,
}) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page } = ann;
	const critical = { outcome: "approve", critical: true, reason: "Money", ruleId: "r1" } as const;
	const gate = await fakeGate(ann, [
		await waiting("op_1", small),
		await waiting("op_2", { ...small, decision: critical }),
	]);
	await gate.pair();
	gate.paused = true;
	await gate.open("op_1");
	await blocked(page, "The server is paused");
	gate.paused = false;
	gate.online = [];
	await gate.open("op_1");
	await blocked(page, "The server is offline");
	gate.online = [SERVER];
	await gate.open("op_2");
	await blocked(page, "Approve this on the server itself");
	await expect(page.getByText("sudo airlock approve op_2")).toBeVisible();
	await inspect(page, "Approval");
});

test("a plan that changes, or runs out of time, can't be approved", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page } = ann;
	const old = await waiting("op_2");
	old.createdAt -= 24 * 60 * 60 * 1000 - 4000;
	const record = await waiting("op_1");
	const gate = await fakeGate(ann, [record, old]);
	await gate.pair();
	await gate.open("op_1");
	await expect(approve(page)).toBeEnabled();
	const next = await waiting("op_1", { preview: orders(38), rows: 38, summary: "Change 38 rows" });
	gate.change({ ...next, updatedAt: Date.now() + 1000 });
	await expect(page.getByText("This changed since you opened it")).toBeVisible();
	await expect(approve(page)).toHaveCount(0);
	await expect(page.locator("ins")).toHaveCount(37);
	await page.getByRole("button", { name: "Show the new version" }).click();
	await expect(page.locator("ins")).toHaveCount(38);
	await expect(approve(page)).toBeEnabled();

	await gate.open("op_2");
	await expect(page.getByText("Too late to approve.")).toBeVisible();
	await expect(approve(page)).toHaveCount(0);
});

test("a failure says why, in the server's own words", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const message = "Two rows were changed since:\norders 4\norders 9";
	const gate = await fakeGate(ann, [
		{ ...(await waiting("op_1")), state: "failed", answer: { state: "failed", message } },
	]);
	await gate.open("op_1");
	await expect(ann.page.getByText("It didn't work.")).toBeVisible();
	await expect(ann.page.getByText("orders 9")).toBeVisible();
	await inspect(ann.page, "Operation");
	await gate.open("op_9");
	await expect(ann.page.getByText("Not found")).toBeVisible();
});
