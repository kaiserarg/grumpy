import { type AlertInput, type Alerts, alertId } from "../../shared/alerts";
import { api } from "./api";

export const canAlert = () =>
	"serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const toUrl = (bytes: ArrayBuffer) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");

const pathOf = (workspaceId: string) => `/workspaces/${workspaceId}/gate/alerts`;

/** The id of this browser's alerts from the workspace, or null when it gets none. */
export async function alertsHere(workspaceId: string, ids: string[]) {
	const registration = await navigator.serviceWorker.getRegistration();
	const subscription = await registration?.pushManager.getSubscription();
	if (!subscription || Notification.permission !== "granted") return null;
	const id = await alertId(workspaceId, subscription.endpoint);
	return ids.includes(id) ? id : null;
}

/** Call it right after a press: browsers only ask people then. */
export async function turnOn(workspaceId: string, publicKey: string) {
	if ((await Notification.requestPermission()) !== "granted") {
		throw new Error("The browser doesn't allow alerts from this site.");
	}
	await navigator.serviceWorker.register("/sw.js");
	const { pushManager } = await navigator.serviceWorker.ready;
	const old = await pushManager.getSubscription();
	const oldKey = old?.options.applicationServerKey;
	if (old && !(oldKey && toUrl(oldKey) === publicKey)) await old.unsubscribe();
	const subscription = await pushManager
		.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
		.catch(() => {
			throw new Error("The browser couldn't reach its push service. Try again later.");
		});
	const { endpoint, keys } = subscription.toJSON();
	const input: AlertInput = {
		endpoint: endpoint ?? "",
		p256dh: keys?.p256dh ?? "",
		auth: keys?.auth ?? "",
	};
	await api("PUT", pathOf(workspaceId), input);
}

/** The browser stays known to its push service, because other workspaces may use it too. */
export const turnOff = (workspaceId: string, id: string) =>
	api("DELETE", `${pathOf(workspaceId)}/${id}`);
export const tryOut = (workspaceId: string, id: string) =>
	api("POST", `${pathOf(workspaceId)}/${id}/test`);

export type { Alerts };
export { pathOf as alertsPath };
