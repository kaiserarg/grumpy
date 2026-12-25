import { z } from "zod";

/** The push services of Chrome, Firefox, Safari and Edge. We send to no other address. */
const SERVICES = [
	/^fcm\.googleapis\.com$/,
	/\.push\.services\.mozilla\.com$/,
	/\.push\.apple\.com$/,
	/\.notify\.windows\.com$/,
];

export function isPushService(address: string) {
	const url = URL.parse(address);
	return (
		url?.protocol === "https:" &&
		!url.port &&
		!url.username &&
		!url.password &&
		SERVICES.some((service) => service.test(url.hostname))
	);
}

const WRONG = "This browser's alerts aren't of a kind we can send";

/** What a browser gives out when someone turns alerts on. */
export const alertInput = z.object(
	{
		endpoint: z.string({ error: WRONG }).max(1000, WRONG).refine(isPushService, WRONG),
		/** A P-256 point: 65 bytes, the first of which is always 4. */
		p256dh: z.string({ error: WRONG }).regex(/^B[\w-]{86}$/, WRONG),
		auth: z.string({ error: WRONG }).regex(/^[\w-]{22}$/, WRONG),
	},
	{ error: WRONG },
);
export type AlertInput = z.infer<typeof alertInput>;

/** Both sides can work it out, so a browser knows which of the alerts is its own. */
export async function alertId(workspaceId: string, endpoint: string) {
	const text = new TextEncoder().encode(`${workspaceId} ${endpoint}`);
	const hash = await crypto.subtle.digest("SHA-256", text);
	return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type Alerts = {
	/** What the browser needs to subscribe. */
	publicKey: string;
	/** Your browsers that get alerts from this workspace. */
	ids: string[];
};
