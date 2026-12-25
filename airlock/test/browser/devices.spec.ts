import type { Page } from "playwright/test";
import type { Device, Server } from "../../src/gate/records";
import { accessible, expect, inspect, invite, item, test } from "./people";

/** Servers that trust these keys. Real ones say so through their connector, which isn't here. */
async function servers(page: Page, trusted: Record<string, string[]>) {
	const list: Server[] = Object.entries(trusted).map(([name, devices]) => ({
		id: name,
		name,
		online: true,
		inPlan: true,
		enrolledAt: 1,
		lastSeenAt: 1,
		about: {
			hostname: name,
			version: "0",
			policyHash: "0".repeat(64),
			policy: { version: 1, rules: [] },
			databases: [],
			devices,
			paused: false,
		},
		policy: null,
	}));
	await page.unroute("**/gate/servers");
	await page.route("**/gate/servers", (route) => route.fulfill({ json: { servers: list } }));
}

/** The keys in this browser, and what happens to someone who tries to take one out. */
const storedKeys = (page: Page) =>
	page.evaluate(async () => {
		const wait = <T>(request: IDBRequest<T>) =>
			new Promise<T>((resolve, reject) => {
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
		const db = await wait(indexedDB.open("approval-device", 1));
		const all = await wait(db.transaction("keys").objectStore("keys").getAll());
		db.close();
		return Promise.all(
			all.map((keys) =>
				crypto.subtle.exportKey("jwk", keys.privateKey).then(
					() => "taken",
					(error: Error) => error.name,
				),
			),
		);
	});

test("someone pairs this browser, sees which servers trust it, and removes it", async ({
	meet,
}) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	await servers(page, { "web-1": [], "web-2": [] });
	await page.goto(`/w/${workspaceId}/settings/devices?approval=an-operation`);
	await expect(page.getByText("Not paired yet.")).toBeVisible();
	await inspect(page, "Settings");
	await page.getByLabel("Name").fill("Ann's phone");
	await page.getByRole("button", { name: "Pair this browser" }).click();

	// They came from an approval, and can go on there.
	await expect(page.getByRole("link", { name: "Back to the approval" })).toHaveAttribute(
		"href",
		`/w/${workspaceId}/approvals/an-operation`,
	);
	const row = item(page, "Ann's phone");
	await expect(row).toContainText("This browser");
	await expect(row).toContainText("Not trusted yet by web-1 and web-2.");
	const { devices } = (await (
		await page.request.get(`/api/workspaces/${workspaceId}/gate/devices`)
	).json()) as { devices: Device[] };
	const device = devices[0] as Device;
	await expect(row.locator("code")).toHaveText(
		`sudo airlock devices accept ${device.publicKey} --name 'Anns phone'`,
	);
	expect(await storedKeys(page)).toEqual(["InvalidAccessError"]);

	// Someone runs the command on one of them, and this page shows it by itself.
	await servers(page, { "web-1": [device.key], "web-2": [] });
	await expect(row).toContainText("Trusted by web-1.");
	await expect(row).toContainText("Not trusted yet by web-2.");
	await inspect(page, "Settings");

	await row.getByRole("button", { name: "Remove" }).click();
	const question = page.getByRole("alertdialog");
	await expect(question).toContainText("web-1 will still trust its key");
	await accessible(page);
	await question.getByRole("button", { name: "Remove" }).click();
	await expect(page.getByText("Not paired yet.")).toBeVisible();
	expect(await storedKeys(page)).toEqual([]);
	const left = page.getByRole("list", { name: "Keys without a device" });
	await expect(left.locator("code")).toHaveText(`sudo airlock devices remove ${device.key}`);
	await inspect(page, "Settings");
});

test("a second person in the same browser needs a key of their own", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const { page, workspaceId } = ann;
	await servers(page, { "web-1": [] });
	const address = `/w/${workspaceId}/settings/devices`;
	await page.goto(address);
	await page.getByRole("button", { name: "Pair this browser" }).click();
	await expect(page.getByRole("main")).toContainText("Paired as");

	const bob = await meet("Bob", { invite: await invite(ann) });
	await page.context().clearCookies();
	await page.context().addCookies(await bob.page.context().cookies());
	await page.goto(address);
	await expect(page.getByText("Not paired yet.")).toBeVisible();
	await expect(item(page, "Ann")).toBeVisible();
	// Members can't remove what isn't theirs.
	await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
	await page.getByRole("button", { name: "Pair this browser" }).click();
	await expect(page.getByRole("main")).toContainText("Paired as");
	expect(await storedKeys(page)).toHaveLength(2);
});

test("an iPhone is told how to keep its key, and the Home Screen gets a name and icons", async ({
	meet,
}) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	const address = `/w/${workspaceId}/settings/devices`;
	const note = page.getByText("Add to Home Screen");
	await page.goto(address);
	await expect(page.getByText("Not paired yet.")).toBeVisible();
	await expect(note).toHaveCount(0);

	const iPhone =
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
	await page.addInitScript((userAgent) => {
		Object.defineProperty(navigator, "userAgent", { get: () => userAgent });
	}, iPhone);
	await page.goto(address);
	await expect(note).toBeVisible();
	await inspect(page, "Settings");

	const link = page.locator("link[rel=manifest]");
	const manifest = await (
		await page.request.get((await link.getAttribute("href")) as string)
	).json();
	expect(manifest).toMatchObject({ name: "Airlock", display: "standalone", start_url: "/" });
	const touchIcon = await page.locator("link[rel=apple-touch-icon]").getAttribute("href");
	for (const icon of [touchIcon, ...manifest.icons.map(({ src }: { src: string }) => src)]) {
		const response = await page.request.get(icon);
		expect([icon, response.headers()["content-type"]]).toEqual([
			icon,
			expect.stringMatching(/^image\//),
		]);
	}
});
