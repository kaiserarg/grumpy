import type { Page } from "playwright/test";
import { accessible, expect, inspect, test } from "./people";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/not-a-real-one";

/** A browser whose push service says yes at once. The real one is on the internet. */
const fakePushService = (page: Page) =>
	page.addInitScript((endpoint) => {
		const key = "fake-subscription";
		const make = (applicationServerKey: string) => {
			const padded = applicationServerKey.replaceAll("-", "+").replaceAll("_", "/");
			return {
				endpoint,
				options: {
					applicationServerKey: Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)).buffer,
				},
				unsubscribe: async () => localStorage.removeItem(key),
				// Any point on the curve will do, and the app's own key is one.
				toJSON: () => ({ endpoint, keys: { p256dh: applicationServerKey, auth: "A".repeat(22) } }),
			};
		};
		PushManager.prototype.getSubscription = async () => {
			const known = localStorage.getItem(key);
			return (known ? make(known) : null) as unknown as PushSubscription;
		};
		PushManager.prototype.subscribe = async (options) => {
			localStorage.setItem(key, options?.applicationServerKey as string);
			return make(options?.applicationServerKey as string) as unknown as PushSubscription;
		};
	}, ENDPOINT);

test("someone turns alerts on, sees one, and turns them off", async ({ meet }) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	await page.context().grantPermissions(["notifications"]);
	await fakePushService(page);
	await page.goto(`/w/${workspaceId}/settings/devices`);
	await expect(page.getByText("Alerts are off in this browser.")).toBeVisible();
	await page.getByRole("button", { name: "Turn alerts on" }).click();
	await expect(page.getByText("Alerts are on. They stop")).toBeVisible();
	await inspect(page, "Settings");
	await page.reload();
	await expect(page.getByRole("button", { name: "Send a test alert" })).toBeVisible();

	// The push itself, as the browser hands it to our service worker.
	const client = await page.context().newCDPSession(page);
	const registrations: { registrationId: string; scopeURL: string }[] = [];
	client.on("ServiceWorker.workerRegistrationUpdated", (event) =>
		registrations.push(...event.registrations),
	);
	await client.send("ServiceWorker.enable");
	await expect.poll(() => registrations.length).toBeGreaterThan(0);
	// A push for a worker that is still starting up is lost.
	await expect
		.poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state))
		.toBe("activated");
	const { registrationId = "", scopeURL = "" } = registrations[0] ?? {};
	await client.send("ServiceWorker.deliverPushMessage", {
		origin: new URL(scopeURL).origin,
		registrationId,
		data: JSON.stringify({
			title: "web-1: a change waits for you",
			text: "Claude asks: Restart nginx",
			path: `/w/${workspaceId}/approvals/one`,
			workspaceId,
		}),
	});
	await expect
		.poll(() =>
			page.evaluate(async () => {
				const registration = await navigator.serviceWorker.ready;
				const shown = await registration.getNotifications();
				return shown.map(({ title, body, data }) => ({ title, body, data }));
			}),
		)
		.toEqual([
			{
				title: "web-1: a change waits for you",
				body: "Claude asks: Restart nginx",
				data: { path: `/w/${workspaceId}/approvals/one` },
			},
		]);

	await page.getByRole("button", { name: "Turn alerts off" }).click();
	await expect(page.getByText("Alerts are off in this browser.")).toBeVisible();
});

test("a browser that can't show alerts says so", async ({ meet }) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	await page.addInitScript(() => {
		delete (window as Partial<typeof window>).PushManager;
	});
	await page.goto(`/w/${workspaceId}/settings/devices`);
	await expect(page.getByText("This browser can't show alerts.")).toBeVisible();
	await accessible(page);
});
