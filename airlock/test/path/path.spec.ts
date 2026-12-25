import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectAgent, type Speaks } from "./agent";
import {
	approve,
	ask,
	expect,
	openFromInbox,
	orders,
	PAID,
	PENDING,
	test,
	undoFromHistory,
} from "./phone";

for (const speaks of ["2026-07-28", "older"] satisfies Speaks[]) {
	test(`37 rows change after a press on a phone, and undo puts them back (agent: ${speaks})`, async ({
		stage,
		phone,
	}) => {
		const untouched = await orders(stage);
		const agent = await connectAgent(stage.url, stage.token, speaks);

		expect(await agent.tools()).toContain("database_update");
		const operationId = await ask(agent, "database_update", {
			server: "web-1",
			database: "shop",
			table: { schema: "public", name: "orders" },
			where: PENDING,
			set: PAID,
		});
		expect(await orders(stage)).toEqual(untouched);

		await test.step("the phone shows 37 rows, and approves", async () => {
			await openFromInbox(phone, stage, operationId);
			await approve(phone, /^Change 37 rows/);
		});

		await test.step("exactly those 37 rows changed", async () => {
			await expect
				.poll(async () => (await agent.call("check_operation", { operation: operationId })).text)
				.toMatch(/done/i);
			const now = await orders(stage);
			const changed = now.filter((row, at) => row !== untouched[at]);
			expect(changed).toHaveLength(37);
			const paid = await stage.shop(
				"SELECT id FROM orders WHERE status = 'paid' AND paid_at = $1 ORDER BY id",
				[PAID.paid_at],
			);
			expect(paid.map(({ id }) => id)).toEqual(Array.from({ length: 37 }, (_, at) => at + 1));
		});

		await test.step("undo waits for a press too, and gives back identical rows", async () => {
			await undoFromHistory(phone, stage, operationId);
			await approve(phone, /\b37 rows/);
			expect(await orders(stage)).toEqual(untouched);
		});
		await agent.close();
	});
}

test("a file changes after a press on a phone, and undo puts its bytes and mode back", async ({
	stage,
	phone,
}) => {
	const path = join(stage.site, "shop.conf");
	chmodSync(path, 0o640);
	const state = () => ({ content: readFileSync(path, "utf8"), mode: statSync(path).mode });
	const untouched = state();
	const content = untouched.content.replace("payment_timeout = 1", "payment_timeout = 30");
	const agent = await connectAgent(stage.url, stage.token);

	const read = await agent.call("file_read", { server: "web-1", path });
	expect(read.text).toContain("payment_timeout = 1");
	const operationId = await ask(agent, "file_write", { server: "web-1", path, content });
	expect(state()).toEqual(untouched);

	await openFromInbox(phone, stage, operationId);
	await expect(phone.getByText("payment_timeout = 30").first()).toBeVisible();
	await approve(phone, /shop\.conf/);
	expect(state()).toEqual({ ...untouched, content });

	await undoFromHistory(phone, stage, operationId);
	await approve(phone, /shop\.conf/);
	expect(state()).toEqual(untouched);
	await agent.close();
});

test("an agent changes a file that holds a password, and neither it nor the phone sees the password", async ({
	stage,
	phone,
}) => {
	const path = join(stage.site, "worker.env");
	const untouched = "WORKERS=1\nDB_PASSWORD=correct-horse-9\n";
	writeFileSync(path, untouched, { mode: 0o600 });
	const agent = await connectAgent(stage.url, stage.token);

	const read = await agent.call("file_read", { server: "web-1", path });
	expect(read.text).toContain("WORKERS=1");
	expect(read.text).not.toContain("horse");
	const operationId = await ask(agent, "file_edit", {
		server: "web-1",
		path,
		find: "WORKERS=1",
		replace: "WORKERS=4",
	});
	expect(readFileSync(path, "utf8")).toBe(untouched);

	await openFromInbox(phone, stage, operationId);
	await expect(phone.getByText("[hidden 1: looks like a password]")).toBeVisible();
	await expect(phone.getByText("correct-horse")).toHaveCount(0);
	await approve(phone, /^Change part of .*worker\.env/);
	expect(readFileSync(path, "utf8")).toBe(untouched.replace("WORKERS=1", "WORKERS=4"));

	await undoFromHistory(phone, stage, operationId);
	await approve(phone, /worker\.env/);
	expect(readFileSync(path, "utf8")).toBe(untouched);
	await agent.close();
});
