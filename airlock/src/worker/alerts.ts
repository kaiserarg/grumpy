import { WAITING_TIME } from "../gate/records";
import { isPushService } from "../shared/alerts";
import { newSenderKey, push, type SenderKey } from "./push";

/** How long an alert may take to reach a phone that is off: as long as the change can wait. */
const SECONDS = WAITING_TIME / 1000;

/** The app's key for push services. Of two first uses at the same time, one key stays. */
export async function senderKey(db: D1Database): Promise<SenderKey> {
	const read = () =>
		db
			.prepare("SELECT public_key AS publicKey, private_key AS privateKey FROM alert_key")
			.first<SenderKey>();
	const known = await read();
	if (known) return known;
	const { publicKey, privateKey } = await newSenderKey();
	await db
		.prepare(
			"INSERT INTO alert_key (id, public_key, private_key) VALUES (1, ?, ?) ON CONFLICT DO NOTHING",
		)
		.bind(publicKey, privateKey)
		.run();
	return (await read()) as SenderKey;
}

/** What `public/sw.js` shows. `path` is what a tap opens. */
export type Alert = { title: string; text: string; path: string };

/**
 * Sends it to every browser of the workspace that wants alerts, or to one. Only people who are still
 * members, and still signed in there, get it. Says how many push services took it.
 */
export async function sendAlert(db: D1Database, workspaceId: string, alert: Alert, id?: string) {
	const { results } = await db
		.prepare(
			`SELECT alerts.id, endpoint, p256dh, auth, origin FROM alerts
			 JOIN members ON members.user_id = alerts.user_id AND members.workspace_id = alerts.workspace_id
			 JOIN users ON users.id = alerts.user_id AND users.suspended_at IS NULL
			 JOIN sessions ON sessions.id = alerts.session_id AND sessions.expires_at > ?1
			 WHERE alerts.workspace_id = ?2 AND (?3 IS NULL OR alerts.id = ?3)`,
		)
		.bind(Date.now(), workspaceId, id ?? null)
		.all<{ id: string; endpoint: string; p256dh: string; auth: string; origin: string }>();
	if (!results.length) return 0;
	const key = await senderKey(db);
	const text = JSON.stringify({ ...alert, workspaceId });
	let sent = 0;
	await Promise.all(
		results.map(async (row) => {
			if (!isPushService(row.endpoint)) return;
			const options = { key, origin: row.origin, seconds: SECONDS };
			const outcome = await push(row, text, options).catch(() => "failed" as const);
			if (outcome === "sent") sent++;
			// Never the endpoint: whoever has it could send there.
			if (outcome === "failed") console.warn(JSON.stringify({ message: "An alert wasn't taken" }));
			if (outcome === "gone") {
				await db.prepare("DELETE FROM alerts WHERE id = ?").bind(row.id).run();
			}
		}),
	);
	return sent;
}
