import { runInDurableObject } from "cloudflare:test";

import { expect, it } from "vitest";
import { KINDS, type Kind } from "../../src/gate/operations";
import { type Filter, Store } from "../../src/worker/gate/store";
import { gateOf } from "../../src/worker/gate/stub";

it("finds what waits and what changed without reading a long history of looks", async () => {
	const gate = gateOf(crypto.randomUUID());
	await runInDurableObject(gate, async (_, { storage }) => {
		const add = (id: string, kind: Kind, state: string, at: number) =>
			storage.sql.exec(
				`INSERT INTO operations (id, server_id, server_name, asked_by, asker_id, operation, state, summary, open, cleared, created_at, updated_at)
				 VALUES (?, 's', 's', 'a', 'a', ?, ?, '', ?, 1, ?, ?)`,
				...[id, JSON.stringify({ kind }), state, state === "waiting" ? 1 : null, at, at],
			);
		for (let i = 0; i < 5000; i++) add(`look-${i}`, "file.read", "done", i * 10);
		// Every kind once, so that a new one that only looks is noticed here.
		const kinds = Object.keys(KINDS) as Kind[];
		kinds.forEach((kind, i) => {
			add(kind, kind, "done", i * 10 + 1);
		});
		add("waits", "file.write", "waiting", 5);

		const read: { rowsRead: number }[] = [];
		const counted = {
			exec: (query: string, ...values: SqlStorageValue[]) => {
				const cursor = storage.sql.exec(query, ...values);
				read.push(cursor);
				return cursor;
			},
		} as SqlStorage;
		const list = (filter: Filter) => {
			read.length = 0;
			const ids = new Store(counted).list({ since: 0, limit: 51, ...filter }).map(({ id }) => id);
			return { ids, rows: read.reduce((sum, { rowsRead }) => sum + rowsRead, 0) };
		};
		const waiting = list({ states: ["waiting"] });
		expect(waiting.ids).toEqual(["waits"]);
		expect(waiting.rows).toBeLessThan(20);

		const changes = list({ changes: true });
		const expected = kinds.filter((kind) => KINDS[kind].changes);
		expect(changes.ids.toSorted()).toEqual([...expected, "waits"].toSorted());
		expect(changes.rows).toBeLessThan(100);
		expect(list({ changes: true, states: ["done", "failed"] }).rows).toBeLessThan(100);
	});
});
