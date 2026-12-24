import { connectAgent } from "./agent";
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

test("undo puts nothing back when rows changed since, and says which", async ({ stage, phone }) => {
	const home = `${stage.url}/w/${stage.workspaceId}`;
	const untouched = await orders(stage);
	const agent = await connectAgent(stage.url, stage.token);
	const operationId = await ask(agent, "database_update", {
		server: "web-1",
		database: "shop",
		table: { schema: "public", name: "orders" },
		where: PENDING,
		set: PAID,
	});
	await openFromInbox(phone, stage, operationId);
	await approve(phone, /^Change 37 rows/);

	// Somebody else goes on working with two of them.
	await stage.shop("UPDATE orders SET status = 'shipped' WHERE id IN (4, 9)");
	const before = await orders(stage);
	await undoFromHistory(phone, stage, operationId);
	const conflicts = /2 of 37 rows changed since: id 4; id 9/;
	await expect(phone.getByText(conflicts).first()).toBeVisible();
	await expect(phone.getByRole("button", { name: "Approve" })).toHaveCount(0);
	expect(await orders(stage)).toEqual(before);

	for (const path of ["", "/history"]) {
		await phone.goto(home + path);
		await expect(phone.getByRole("listitem").filter({ hasText: conflicts })).toBeVisible();
	}

	// Once the rows are as the change left them, it can be undone after all.
	await stage.shop("UPDATE orders SET status = 'paid' WHERE id IN (4, 9)");
	await undoFromHistory(phone, stage, operationId);
	await approve(phone, /\b37 rows/);
	expect(await orders(stage)).toEqual(untouched);
	await phone.goto(`${home}/history`);
	await expect(phone.getByRole("link", { name: "Undone" }).first()).toBeVisible();
	await agent.close();
});
