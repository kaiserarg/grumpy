import type { Plan, Preview } from "../../gate/messages";
import type { Condition } from "../../gate/operations";

/**
 * The made-up server and agent behind /demo. Nothing here talks to anything. The plans have the same type
 * as real ones, so the real screens can show them.
 */
export const SERVER = "shop-server";
export const AGENT = "Claude Code (simulated)";
const ROWS = 37;

type Cells = (string | null)[];
const COLUMNS = ["id", "customer", "total", "paid_at", "status"];
const two = (value: number) => String(value).padStart(2, "0");

const stuck: Cells[] = Array.from({ length: ROWS }, (_, n) => [
	String(4102 + n * 3),
	`customer-${11 + ((n * 7) % 60)}`,
	`${18 + ((n * 13) % 90)}.${two((n * 25) % 100)}`,
	`2026-12-0${1 + Math.floor(n / 9)} ${two(8 + (n % 9))}:${two((n * 17) % 60)}:00+00`,
	"pending",
]);
const fixed = stuck.map((row) => [...row.slice(0, -1), "paid"]);

const where: Condition[] = [
	{ column: "status", is: "=", value: "pending" },
	{ column: "paid_at", is: "not null" },
];

const rows = (from: Cells[], to: Cells[]): Preview => ({
	type: "rows",
	table: "public.orders",
	columns: COLUMNS,
	key: ["id"],
	changes: from.map((before, at) => ({ before, after: to[at] ?? null })),
	more: 0,
});

const base = {
	v: 1,
	serverId: SERVER,
	policyHash: "simulated",
	decision: {
		outcome: "approve",
		critical: false,
		reason: "Changes wait for a person",
		ruleId: null,
	},
	before: "simulated",
	after: "simulated",
	rows: ROWS,
	createdAt: 0,
} as const;

export const changePlan: Plan = {
	...base,
	operationId: "demo-change",
	operation: {
		kind: "database.update",
		database: "shop",
		table: { schema: "public", name: "orders" },
		where,
		set: { status: "paid" },
	},
	summary: `Change ${ROWS} rows in shop/public.orders`,
	preview: rows(stuck, fixed),
	undoable: true,
};

export const undoPlan: Plan = {
	...base,
	operationId: "demo-undo",
	operation: { kind: "undo", operationId: changePlan.operationId },
	summary: `Put back ${ROWS} rows in shop/public.orders`,
	preview: rows(fixed, stuck),
	undoable: false,
};

/** One thing in the agent's session. `asked` is what goes through the door, `text` what comes back. */
export type Entry = { from: "you" | "agent" | "door"; text: string; asked?: string; code?: string };

/** Up to the change, which then waits. */
export const investigation: Entry[] = [
	{
		from: "you",
		text: "Customers paid, but their orders still say pending. Find out why and fix them.",
	},
	{
		from: "door",
		asked: "Read container logs: shop-api",
		text: "Looking is allowed, so it ran.",
		code: "POST /webhooks/payment 200\nignored event payment.succeeded\nPOST /webhooks/payment 200\nignored event payment.succeeded",
	},
	{
		from: "door",
		asked: "Read a file: /srv/shop/webhook.js",
		text: "Looking is allowed, so it ran.",
		code: 'if (event.type === "payment_succeeded") {\n  await markPaid(event.orderId);\n}',
	},
	{
		from: "agent",
		text: "The code waits for payment_succeeded, with an underscore. The payment service sends payment.succeeded, with a dot. So these orders were never marked as paid.",
	},
	{
		from: "door",
		asked: "Read rows: shop",
		text: "Looking is allowed, so it ran.",
		code: `SELECT count(*) FROM orders\nWHERE status = 'pending' AND paid_at IS NOT NULL\n\n${ROWS}`,
	},
	{
		from: "agent",
		text: `${ROWS} orders are affected. The fix for the code goes into your repository. Here, I'm asking to mark these orders as paid.`,
	},
];

export const afterApproval: Entry = {
	from: "door",
	asked: changePlan.summary,
	text: `Approved by you. It checked the ${ROWS} rows again, saved a restore point, and changed them.`,
};
export const afterDenial: Entry = {
	from: "door",
	asked: changePlan.summary,
	text: "Denied by you. Nothing was changed, and the agent was told so.",
};
export const afterUndo: Entry = {
	from: "door",
	asked: undoPlan.summary,
	text: `Approved by you. Nobody had changed the ${ROWS} rows since, so all of them have their old values again.`,
};
export const afterKeeping: Entry = {
	from: "door",
	asked: undoPlan.summary,
	text: "Denied by you. The rows keep their new values.",
};
