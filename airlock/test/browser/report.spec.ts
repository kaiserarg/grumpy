import type { OperationRecord } from "../../src/gate/records";
import { makeReport, monthsUntil } from "../../src/shared/report";
import { expect, inspect, test } from "./people";

const [, last = ""] = monthsUntil(Date.now(), 2);
const record = (id: string, change: Partial<OperationRecord>): OperationRecord => ({
	id,
	serverId: "s1",
	serverName: "shop-1",
	askedBy: "Claude Code",
	operation: { kind: "file.write", path: "/srv/shop/config.json", content: "" },
	state: "done",
	summary: "Write /srv/shop/config.json",
	plan: null,
	planHash: null,
	answer: null,
	decidedBy: "Ann",
	undoable: true,
	undoneBy: null,
	undoes: null,
	createdAt: Date.parse(`${last}-03T14:05:00Z`),
	updatedAt: 0,
	...change,
});
const long = `/srv/${"a-very-long-folder-name/".repeat(8)}settings.json`;
const RECORDS = [
	record("1", {}),
	record("2", { summary: "Change 37 rows in shop/public.orders", undoneBy: "3" }),
	record("3", { operation: { kind: "undo", operationId: "2" }, summary: "Undo: change 37 rows" }),
	record("4", { state: "denied", summary: `Delete ${long}`, decidedBy: "Bo" }),
	record("5", {
		state: "refused",
		operation: { kind: "file.read", path: "/etc/shadow", offset: 0, length: 1 },
		summary: "Read a file: /etc/shadow",
		decidedBy: null,
	}),
	record("6", { decidedBy: null, summary: "Restart web", askedBy: "Codex" }),
];

test("a month's report, on the screen and on paper", async ({ meet }, info) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	const path = `/w/${workspaceId}/report`;
	await page.goto(path);
	await expect(page.getByText("It comes with the Agency plan")).toBeVisible();
	await inspect(page, "Report");

	await page.route("**/billing", async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), plan: "agency" } });
	});
	await page.route("**/gate/servers", (route) =>
		route.fulfill({ json: { servers: [{ id: "s1", name: "shop-1" }] } }),
	);
	await page.route("**/gate/report?*", (route) => {
		const query = new URL(route.request().url()).searchParams;
		const month = query.get("month") ?? "";
		route.fulfill({ json: makeReport(month, month === last ? RECORDS : []) });
	});
	await page.goto(path);
	await expect(page.getByText("No changes were asked for in this month.")).toBeVisible();
	await inspect(page, "Report");
	await page.getByLabel("Month").selectOption(last);
	await page.getByLabel("Server").selectOption("shop-1");
	await expect(page.getByRole("heading", { level: 2 })).toContainText("shop-1");
	await expect(page.getByText("2 approved by a person, 1 by a rule")).toBeVisible();
	await expect(page.getByText("Approved by Ann, undone later")).toBeVisible();
	await expect(page.getByText("Denied by Bo")).toBeVisible();
	await inspect(page, "Report");
	await info.attach("screen", { body: await page.screenshot({ fullPage: true }) });

	await page.emulateMedia({ media: "print", colorScheme: "dark" });
	await expect(page.getByText("Approved by Ann, undone later")).toBeVisible();
	await expect(page.getByLabel("Month")).toBeHidden();
	await expect(page.getByRole("button", { name: "Print" })).toBeHidden();
	await expect(page.getByRole("navigation", { name: "Main" })).toBeHidden();
	const color = await page.evaluate(() => getComputedStyle(document.body).color);
	const light = await page.evaluate(() => {
		document.documentElement.classList.remove("dark");
		return getComputedStyle(document.body).color;
	});
	expect(color).toBe(light);
});
