import { accessible, expect, inspect, invite, item, post, test } from "./people";

test("add an agent, connect with its token, and revoke it", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page } = ann;
	await page.goto(`/w/${ann.workspaceId}/settings/agents`);
	await expect(page.getByText("No agents yet.")).toBeVisible();

	await page.getByRole("button", { name: "Add an agent" }).click();
	await page.getByLabel("Name").fill("Claude on my laptop");
	await accessible(page);
	await page.getByRole("button", { name: "Make a token" }).click();
	await expect(page.getByRole("heading", { name: "Connect Claude on my laptop" })).toBeFocused();
	const token = (await page.getByText(/^alk_[0-9a-f]{64}$/).textContent()) ?? "";
	await expect(page.getByText(`claude mcp add`)).toContainText(token);
	await inspect(page, "Settings");
	await page.getByRole("tab", { name: "Codex" }).click();
	await expect(page.getByText("[mcp_servers.")).toBeVisible();
	await page.getByRole("tab", { name: "Cursor" }).click();
	await expect(page.getByText('"mcpServers"')).toContainText(token);
	await inspect(page, "Settings");

	// A plain client, as an agent would connect. It sends no Origin, unlike a page.
	const { baseURL } = test.info().project.use;
	const list = () =>
		fetch(`${baseURL}/mcp`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
	const answer = (await (await list()).json()) as { result: { tools: unknown[] } };
	expect(answer.result.tools.length).toBeGreaterThan(10);

	await page.getByRole("button", { name: "I've copied it" }).click();
	await page.reload();
	await expect(item(page, "Claude on my laptop")).toContainText("Used in the last two hours");
	await expect(page.getByText(token)).toHaveCount(0);

	const bo = await meet("Bo", { invite: await invite(ann) });
	await bo.page.goto(`/w/${ann.workspaceId}/settings/agents`);
	await expect(item(bo.page, "Claude on my laptop")).toBeVisible();
	await expect(bo.page.getByRole("button", { name: /Add an agent|Revoke/ })).toHaveCount(0);

	await page.getByRole("button", { name: "Revoke Claude on my laptop" }).click();
	await page.getByRole("button", { name: "Revoke", exact: true }).click();
	await expect(page.getByText("No agents yet.")).toBeVisible();
	expect((await list()).status).toBe(401);
});

test("an agent for one server only, with names as long as they get", async ({ meet }) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	const server = "w".repeat(40);
	await post(page, `/workspaces/${workspaceId}/gate/servers`, { name: server });
	await page.goto(`/w/${workspaceId}/settings/agents`);
	await page.getByRole("button", { name: "Add an agent" }).click();
	await page.getByLabel("Name").fill("A".repeat(80));
	await page.getByRole("radio", { name: "Only some" }).click();
	await page.getByRole("button", { name: "Make a token" }).click();
	await expect(page.getByRole("alert")).toHaveText("Choose at least one server");
	await page.getByRole("checkbox", { name: server }).click();
	await accessible(page);
	await page.getByRole("button", { name: "Make a token" }).click();
	await expect(item(page, "A".repeat(80))).toContainText(`${server}. Never used`);
	await inspect(page, "Settings");
});
