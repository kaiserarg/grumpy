import type { Policy, Rule } from "../../src/gate/policy";
import { accessible, expect, inspect, invite, item, type Person, post, test } from "./people";
import { pretendServer } from "./pretend-server";

const rule = (more: Partial<Rule>): Rule => ({
	id: "own",
	outcome: "never",
	kinds: [],
	critical: false,
	...more,
});
const file = (...rules: Rule[]): Policy => ({ version: 1, rules });
const base = () => test.info().project.use.baseURL as string;

/** A connected server, without clicking through the setup. */
async function addServer({ page, workspaceId }: Person, name: string, policy = file()) {
	const { code } = await post(page, `/workspaces/${workspaceId}/gate/servers`, { name });
	const server = await pretendServer(base(), code);
	await server.connect({ policy });
	return server;
}

test("adding a server, until it is connected", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page } = ann;
	await page.goto(`/w/${ann.workspaceId}/servers`);
	await expect(page.getByText("No servers yet")).toBeVisible();
	await inspect(page, "Servers");
	await page.getByRole("button", { name: "Add server" }).click();
	const dialog = page.getByRole("dialog");
	// It must never get into a command that someone pastes on a server.
	const name = "web-1; $(reboot)";
	await dialog.getByLabel("Name").fill(name);
	await dialog.getByRole("button", { name: "Add server" }).click();

	await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
	const command = page.getByRole("figure").filter({ hasText: "airlock enroll" }).locator("code");
	const text = (await command.textContent()) ?? "";
	expect(text).toMatch(/^sudo airlock enroll http:\/\/localhost:\d+ [A-Z0-9-]+$/);
	for (const more of ["folders add /srv/shop", "databases add shop", "docker on"])
		await expect(page.getByText(`sudo airlock ${more}`)).toBeVisible();
	await expect(page.locator("code", { hasText: "reboot" })).toHaveCount(0);
	await expect(page.locator("time")).toHaveText(/^(10|9):\d\d$/);
	await inspect(page, name);

	const server = await pretendServer(base(), text.split(" ").at(-1) as string);
	await expect(page.getByText("The server has its key.")).toBeVisible();
	await server.connect();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
	await expect(page.getByText("web-1.internal")).toBeVisible();
	await expect(page.getByText("Online")).toBeVisible();
	await inspect(page, name);

	server.stop();
	await expect(page.getByText("Offline").first()).toBeVisible();
	await server.connect({ paused: true, devices: ["ab12".repeat(8)] });
	await expect(page.getByText("Paused on the server")).toBeVisible();
	await expect(page.getByText(`sudo airlock devices remove ${"ab12".repeat(8)}`)).toBeVisible();
	server.stop();

	await page.getByLabel("Server name").fill("web-1");
	await page.getByRole("button", { name: "Rename" }).click();
	await expect(page.getByRole("heading", { name: "web-1", level: 1 })).toBeVisible();
	await page.getByRole("button", { name: "Remove server…" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Remove server" }).click();
	await expect(page.getByText("No servers yet")).toBeVisible();
});

test("a code that ran out is replaced by a new one", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page, workspaceId } = ann;
	const { server, code } = await post(page, `/workspaces/${workspaceId}/gate/servers`, {
		name: "web-1",
	});
	await page.goto(`/w/${workspaceId}/servers/${server.id}`);
	await page.getByRole("button", { name: "Make a new code" }).click();
	const command = page.getByRole("figure").filter({ hasText: "airlock enroll" }).locator("code");
	await expect(command).not.toContainText(code);
	await expect(pretendServer(base(), code)).rejects.toThrow(/wrong, used or too old/);
});

test("rules are sentences, and say where the server is stricter", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page, workspaceId } = ann;
	const server = await addServer(ann, "web-1");
	await page.goto(`/w/${workspaceId}/rules`);
	await expect(page.getByText("No rules yet")).toBeVisible();
	await inspect(page, "Rules");

	await page.getByRole("button", { name: "Add rule" }).click();
	const form = page.getByRole("dialog");
	await form.getByLabel("About").selectOption("Databases");
	await form.getByLabel("Only in these tables (optional)").fill("orders");
	await form.getByLabel("What happens").selectOption("Runs without asking");
	await form.getByLabel("Up to this many rows (optional)").fill("50");
	await accessible(page);
	await form.getByRole("button", { name: "Add rule" }).click();
	await expect(form.getByRole("alert")).toContainText("shop/public.orders");
	await form.getByLabel("Only in these tables (optional)").fill("shop/public.orders");
	await form.getByRole("button", { name: "Add rule" }).click();

	const sentence = "Any change to up to 50 rows an hour in shop/public.orders runs without asking";
	const line = item(page, sentence);
	await expect(line).toContainText("web-1 has a stricter file of its own");
	await line.getByText("Allow it there too").click();
	const copied = JSON.parse((await line.locator("code").textContent()) ?? "") as Rule;
	expect(copied).toMatchObject({ outcome: "run", tables: ["shop/public.orders"], maxRows: 50 });
	// Without the message about the new rule, whose colors would be measured while it fades.
	await page.reload();
	await line.getByText("Allow it there too").click();
	await inspect(page, "Rules");

	const answer = page.getByRole("main").getByRole("status").last();
	await expect(answer).toContainText("Runs without asking");
	await expect(answer).toContainText("in the last hour");
	await page.getByLabel("Where").selectOption("web-1, with its own file");
	await expect(answer).toContainText("Waits for approval");
	// The owner puts the rule in the server's file, and then it counts.
	await server.tell({ policy: file(copied) });
	await page.reload();
	await expect(line).toBeVisible();
	await expect(line).not.toContainText("stricter");
	await page.getByLabel("Where").selectOption("web-1, with its own file");
	await expect(answer).toContainText("Runs without asking");
	await page.getByLabel("An agent asks to").selectOption("Read rows");
	await expect(answer).toContainText("Looking is allowed");
	await expect(answer).not.toContainText("in the last hour");
	await page.getByLabel("An agent asks to").selectOption("Change rows");
	await page.getByLabel("Rows", { exact: true }).fill("51");
	await expect(answer).toContainText("Waits for approval");
	await page.getByLabel("Rows", { exact: true }).fill("1204");
	await expect(answer).toContainText("Is refused");
	await expect(answer).toContainText("1,000");

	await line.getByRole("button", { name: /^Change/ }).click();
	await form.getByLabel("Up to this many rows (optional)").fill("20");
	await form.getByRole("button", { name: "Save rule" }).click();
	await expect(item(page, "up to 20 rows")).toBeVisible();
	await item(page, "up to 20 rows")
		.getByRole("button", { name: /^Remove/ })
		.click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
	await expect(page.getByText("No rules yet")).toBeVisible();
	server.stop();
});

test("a server can have rules of its own, and its file is only shown", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page, workspaceId } = ann;
	const secret = rule({ kinds: ["file.*"], paths: ["/srv/app/secret/**"] });
	const server = await addServer(ann, "web-1", file(secret));
	await page.goto(`/w/${workspaceId}/servers/${server.serverId}`);
	const own = page.getByRole("list", { name: "The server's own rules" });
	await expect(own).toContainText("Anything with files in /srv/app/secret/** is never allowed");
	await expect(own.getByRole("button")).toHaveCount(0);

	await page.getByRole("button", { name: "Give this server rules of its own" }).click();
	await page.getByRole("button", { name: "Add rule" }).click();
	const form = page.getByRole("dialog");
	await form.getByLabel("Only in these folders or files (optional)").fill("/srv/app/**");
	await form.getByLabel("What happens").selectOption("Runs without asking");
	await form.getByRole("button", { name: "Add rule" }).click();
	const mine = page.getByRole("list", { name: "Rules for this server" });
	await expect(mine).toContainText("Writing or deleting files in /srv/app/** runs without asking");
	await expect(mine).toContainText("it still waits for approval there");
	// Without the message about the new rule, whose colors would be measured while it fades.
	await page.reload();
	await expect(mine).toBeVisible();
	await inspect(page, "web-1");

	await page.goto(`/w/${workspaceId}/rules`);
	await expect(page.getByText("These rules don't count on web-1")).toBeVisible();
	server.stop();
});

test("a member reads servers and rules, and changes nothing", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const server = await addServer(ann, "web-1");
	const { page } = await meet("Bo", { invite: await invite(ann) });
	await page.goto(`/w/${ann.workspaceId}/servers`);
	await expect(item(page, "web-1")).toContainText("Online");
	await expect(page.getByRole("button", { name: "Add server" })).toHaveCount(0);
	await inspect(page, "Servers");
	// As after a change to a smaller plan. The answer is changed here, not the plan.
	// It is fetched once, before: a page that is left takes its own requests with it.
	const answer = await page.request.get(`/api/workspaces/${ann.workspaceId}/gate/servers`);
	const { servers } = await answer.json();
	const over = servers.map((each: object) => ({ ...each, inPlan: false }));
	await page.route("**/gate/servers", (route) => route.fulfill({ json: { servers: over } }));
	await page.reload();
	await expect(item(page, "web-1")).toContainText("Over the plan's limit");
	await inspect(page, "Servers");
	await page.getByRole("link", { name: "web-1" }).click();
	await expect(page.getByText("web-1.internal")).toBeVisible();
	await expect(page.getByText("You can still undo.")).toBeVisible();
	await expect(page.getByRole("button", { name: /Remove|Rename|rules/ })).toHaveCount(0);
	await page.goto(`/w/${ann.workspaceId}/rules`);
	await expect(page.getByText("Only admins can change the rules.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Add rule" })).toHaveCount(0);
	server.stop();
});
