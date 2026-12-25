import type { Context } from "hono";
import { gateOf } from "./gate/stub";
import { type AppEnv, fail } from "./http";

/**
 * Rows of one table in a download. `owner` is the column that holds the person's or workspace's id.
 * `columns` are listed one by one, so a new column with a secret in it can't slip out.
 */
type Part = { name: string; table: string; owner: string; columns: string[] };

const workspaceName = "(SELECT name FROM workspaces WHERE id = workspace_id) AS workspace";
const personName = "(SELECT name FROM users WHERE id = user_id) AS name";
const personEmail = "(SELECT email FROM users WHERE id = user_id) AS email";

export const PERSON: Part[] = [
	{
		name: "profile",
		table: "users",
		owner: "id",
		columns: ["id", "name", "email", "confirmed_email", "created_at", "last_seen_at"],
	},
	{
		name: "workspaces",
		table: "members",
		owner: "user_id",
		columns: ["workspace_id", workspaceName, "role", "created_at"],
	},
	{
		name: "sessions",
		table: "sessions",
		owner: "user_id",
		columns: ["user_agent", "created_at", "last_seen_at", "expires_at"],
	},
	{
		name: "invites",
		table: "invites",
		owner: "created_by",
		columns: ["workspace_id", workspaceName, "role", "single_use", "email", "expires_at"],
	},
	{
		name: "approval_devices",
		table: "devices",
		owner: "user_id",
		columns: ["workspace_id", workspaceName, "name", "public_key", "created_at"],
	},
	{
		name: "alerts",
		table: "alerts",
		owner: "user_id",
		columns: ["workspace_id", workspaceName, "endpoint", "created_at"],
	},
	{
		name: "agent_tokens",
		table: "agent_tokens",
		owner: "created_by",
		columns: ["workspace_id", workspaceName, "name", "created_at", "last_used_at"],
	},
	{
		name: "messages_to_us",
		table: "support_messages",
		owner: "user_id",
		columns: ["email", "text", "created_at"],
	},
	{
		name: "emails_sent",
		table: "outbox",
		owner: "sent_by",
		columns: ["to_email", "subject", "status", "created_at", "sent_at"],
	},
	{
		name: "activity",
		table: "activity",
		owner: "user_id",
		columns: ["workspace_id", "action", "details", "created_at"],
	},
];

export const WORKSPACE: Part[] = [
	{
		name: "settings",
		table: "workspaces",
		owner: "id",
		columns: ["id", "name", "created_at"],
	},
	{
		name: "members",
		table: "members",
		owner: "workspace_id",
		columns: ["user_id", personName, personEmail, "role", "created_at"],
	},
	{
		name: "invites",
		table: "invites",
		owner: "workspace_id",
		columns: ["created_by", "role", "single_use", "email", "expires_at"],
	},
	{
		name: "subscriptions",
		table: "subscriptions",
		owner: "workspace_id",
		columns: ["plan", "interval", "status", "renews_at", "ends_at"],
	},
	{
		name: "activity",
		table: "activity",
		owner: "workspace_id",
		columns: ["user_id", personName, "action", "details", "created_at"],
	},
	{
		name: "servers",
		table: "servers",
		owner: "workspace_id",
		columns: ["id", "name", "about", "policy", "created_at", "enrolled_at", "last_seen_at"],
	},
	{
		name: "approval_devices",
		table: "devices",
		owner: "workspace_id",
		columns: ["user_id", personName, "name", "public_key", "created_at"],
	},
	{
		name: "agent_tokens",
		table: "agent_tokens",
		owner: "workspace_id",
		columns: ["name", "server_ids", "created_by", "created_at", "last_used_at"],
	},
	{
		name: "rules",
		table: "policies",
		owner: "workspace_id",
		columns: ["policy", "updated_by", "updated_at"],
	},
];

/** Data about people or workspaces that no download has, as `table.column`, with the reason. */
export const LEFT_OUT: Record<string, string> = {
	"billing_customers.workspace_id": "Only Stripe's ids. The payments themselves are at Stripe",
	"alerts.workspace_id": "Whose browsers get alerts is in each person's own download",
	"two_step.user_id": "The secret that makes the codes",
	"recovery_codes.user_id": "Hashes of the codes",
	"half_sign_ins.user_id": "Sign-ins that wait for a code for ten minutes",
	"email_tokens.user_id": "Secret links that stop working within days",
};

/** Small enough for memory, and for the 1,000 queries that the free plan allows in a request. */
const PAGE = 5000;

/** Times as text a person can read, and stored JSON as JSON. */
const readable = (key: string, value: unknown) => {
	if (key.endsWith("_at") && typeof value === "number") return new Date(value).toISOString();
	if (key === "details" && typeof value === "string") return JSON.parse(value);
	return value;
};

/** The file's text, a page of rows at a time, so its size doesn't matter. */
async function* write(db: D1Database, parts: Part[], ownerId: string) {
	yield `{\n"exported_at": ${JSON.stringify(new Date().toISOString())}`;
	for (const { name, table, owner, columns } of parts) {
		yield `,\n${JSON.stringify(name)}: [`;
		const page = db.prepare(
			`SELECT ${columns.join(", ")}, ${table}.rowid AS _row FROM ${table}
			 WHERE ${owner} = ? AND ${table}.rowid > ? ORDER BY ${table}.rowid LIMIT ${PAGE}`,
		);
		let last = 0;
		let separator = "\n";
		for (;;) {
			const { results } = await page.bind(ownerId, last).all<{ _row: number }>();
			let text = "";
			for (const { _row, ...row } of results) {
				text += separator + JSON.stringify(row, readable);
				separator = ",\n";
				last = _row;
			}
			if (text) yield text;
			if (results.length < PAGE) break;
		}
		yield "\n]";
	}
}

/** What agents asked for, which is in the workspace's Gate and not in the database. Newest first. */
export async function* writeOperations(workspaceId: string) {
	const PAGE = 200;
	yield ',\n"operations": [';
	let before: string | undefined;
	let separator = "\n";
	for (;;) {
		const found = await gateOf(workspaceId).list({ before, limit: PAGE });
		for (const { createdAt, updatedAt, plan: _, ...operation } of found) {
			const times = {
				createdAt: new Date(createdAt).toISOString(),
				updatedAt: new Date(updatedAt).toISOString(),
			};
			yield separator + JSON.stringify({ ...operation, ...times });
			separator = ",\n";
		}
		before = found.at(-1)?.id;
		if (found.length < PAGE) break;
	}
	yield "\n]";
}

async function* whole(...parts: AsyncIterable<string>[]) {
	for (const part of parts) yield* part;
	yield "\n}\n";
}

/** Answers with everything in `parts` that belongs to `ownerId`, and what `more` adds, as a JSON file. */
export async function download(
	c: Context<AppEnv>,
	parts: Part[],
	ownerId: string,
	...more: AsyncIterable<string>[]
) {
	const { success } = await c.env.EXPORT_LIMIT.limit({ key: c.var.user.id });
	if (!success) return fail(429, "You just downloaded this. Wait a minute and try again.");
	const text = whole(write(c.env.DB, parts, ownerId), ...more);
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const { value, done } = await text.next();
			if (done) controller.close();
			else controller.enqueue(encoder.encode(value));
		},
	});
	return c.body(stream, 200, {
		"content-type": "application/json",
		"content-disposition": 'attachment; filename="data.json"',
		"cache-control": "no-store",
	});
}
