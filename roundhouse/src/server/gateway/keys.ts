// Keys for other programs. Only a hash is kept, so a key can be shown once and never again.
import { timingSafeEqual } from "node:crypto";
import type { z } from "zod";
import type { App, AppChange, NewApp } from "../../shared/apps.ts";
import type { Mode } from "../../shared/llm.ts";
import type { QuotaState } from "../../shared/quota.ts";
import type { Hub } from "../hub.ts";
import { addQuota, changeQuota, quotas, removeQuota } from "../quota/quotas.ts";
import { hash, token } from "../secrets.ts";

type Row = {
	id: string;
	name: string;
	key_hash: string;
	key_hint: string;
	mode: Mode | null;
	private: number;
	projects: number;
	created_at: string;
	used_at: string | null;
};
type Limit = z.output<typeof NewApp>["limit"];

/** The one limit in dollars that this page sets. Others can be added on the Usage page. */
const limitOf = (all: QuotaState[], id: string) =>
	all.find(({ scope, unit }) => scope.type === "app" && scope.id === id && unit === "dollars");

export function apps(hub: Hub): App[] {
	const all = quotas(hub);
	return hub.db.all<Row>("SELECT * FROM apps ORDER BY created_at, name").map((row) => {
		const limit = limitOf(all, row.id);
		return {
			id: row.id,
			name: row.name,
			hint: row.key_hint,
			mode: row.mode,
			private: !!row.private,
			projects: !!row.projects,
			limit: limit?.enabled ? { amount: limit.amount, span: limit.span, used: limit.used } : null,
			createdAt: row.created_at,
			usedAt: row.used_at,
		};
	});
}

const makeKey = () => {
	const key = `rh-${token()}`;
	return { key, hashed: hash(key), hint: key.slice(-4) };
};

function setLimit(hub: Hub, id: string, limit: Limit) {
	const found = limitOf(quotas(hub), id);
	if (!limit) {
		if (found) removeQuota(hub, found.id);
	} else if (found) changeQuota(hub, found.id, { ...limit, enabled: true });
	else
		addQuota(hub, {
			label: "",
			scope: { type: "app", id },
			unit: "dollars",
			...limit,
			resetsAt: null,
			hard: true,
			enabled: true,
		});
}

const one = (hub: Hub, id: string) => apps(hub).find((app) => app.id === id);

/** The only time the key is seen. */
export function addApp(hub: Hub, app: z.output<typeof NewApp>): { app: App; key: string } {
	const id = token();
	const { key, hashed, hint } = makeKey();
	hub.db.tx(() => {
		hub.db.run(
			"INSERT INTO apps (id, name, key_hash, key_hint, mode, private, projects, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
			id,
			app.name,
			hashed,
			hint,
			app.mode,
			+app.private,
			+app.projects,
			hub.now().toISOString(),
		);
		setLimit(hub, id, app.limit);
	});
	hub.bus.tell("apps", id);
	return { app: one(hub, id)!, key };
}

export function changeApp(hub: Hub, id: string, change: AppChange): App | undefined {
	const app = one(hub, id);
	if (!app) return;
	const next = { ...app, ...change };
	hub.db.tx(() => {
		hub.db.run(
			"UPDATE apps SET name = ?, mode = ?, private = ?, projects = ? WHERE id = ?",
			next.name,
			next.mode,
			+next.private,
			+next.projects,
			id,
		);
		if (change.limit !== undefined) setLimit(hub, id, change.limit);
	});
	hub.bus.tell("apps", id);
	return one(hub, id);
}

/** Remembered, so that going back to an older backup doesn't make the key work again. */
function endKey(hub: Hub, id: string) {
	const row = hub.db.get<Row>("SELECT * FROM apps WHERE id = ?", id);
	if (row) hub.db.set("ended_keys", [...hub.db.setting<string[]>("ended_keys", []), row.key_hash]);
}

/** The old key stops working at once. */
export function renewKey(hub: Hub, id: string): { app: App; key: string } | undefined {
	const { key, hashed, hint } = makeKey();
	const changed = hub.db.tx(() => {
		endKey(hub, id);
		return hub.db.run("UPDATE apps SET key_hash = ?, key_hint = ? WHERE id = ?", hashed, hint, id).changes;
	});
	if (!changed) return;
	hub.bus.tell("apps", id);
	return { app: one(hub, id)!, key };
}

/** What it used stays in the ledger. */
export function removeApp(hub: Hub, id: string): boolean {
	const gone = hub.db.tx(() => {
		endKey(hub, id);
		hub.db.run("DELETE FROM quotas WHERE scope_type = 'app' AND scope_id = ?", id);
		return hub.db.run("DELETE FROM apps WHERE id = ?", id).changes > 0;
	});
	if (gone) {
		hub.bus.tell("apps", id);
		hub.bus.tell("quotas", id);
	}
	return gone;
}

export type Caller = { id: string; name: string; private: boolean; projects: boolean };

/** Whose key this is. Takes the same time whether a key is nearly right or not at all. */
export function callerOf(hub: Hub, key: string): Caller | undefined {
	const given = Buffer.from(hash(key));
	let found: Row | undefined;
	for (const row of hub.db.all<Row>("SELECT * FROM apps"))
		if (timingSafeEqual(Buffer.from(row.key_hash), given)) found = row;
	if (!found) return;
	const now = hub.now();
	// Once a minute is enough for "last used", and spares a write on every request.
	if (!found.used_at || now.getTime() - Date.parse(found.used_at) > 60_000) {
		hub.db.run("UPDATE apps SET used_at = ? WHERE id = ?", now.toISOString(), found.id);
		hub.bus.tell("apps", found.id);
	}
	return { id: found.id, name: found.name, private: !!found.private, projects: !!found.projects };
}
