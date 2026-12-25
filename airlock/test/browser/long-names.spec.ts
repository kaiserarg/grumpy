import { expect, invite, PASSWORD, post, test } from "./people";

const PERSON = "Wolfeschlegelsteinhausenbergerdorff Maximiliana Konstantinopolitana Huber-Lang";
const COMPANY = "Internationaleversicherungsgesellschaftsverwaltung & Partners of the North Sea";

test("the longest names fit on every width", async ({ meet }, { project }) => {
	test.skip(project.name === "phone", "Sets its own widths");
	const { page } = await meet("Ann");
	const email = `${"ann".repeat(18)}@${crypto.randomUUID()}.example.com`;
	const signup = { name: PERSON, email, password: PASSWORD, workspace: COMPANY };
	const { workspaceId } = await post(page, "/auth/signup", signup);
	const token = await invite({ page, name: PERSON, email, workspaceId });
	const paths = ["", "/settings", "/settings/members", "/settings/activity"].map(
		(path) => `/w/${workspaceId}${path}`,
	);
	for (const path of [...paths, "/account", "/new", `/join/${token}`]) {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await expect(page.getByRole("status", { name: "Loading" })).toHaveCount(0);
		for (const width of [320, 768, 1024]) {
			await page.setViewportSize({ width, height: 800 });
			const tooWide = () =>
				page.evaluate(() => document.documentElement.scrollWidth - document.body.clientWidth);
			await expect.poll(tooWide, `${path} at ${width}`).toBeLessThanOrEqual(0);
		}
	}
});
