/**
 * Fills a room with pretend players, so one person can try a match alone.
 *
 *   node scripts/bots.mjs CODE [how many] [url]
 *
 * Open a room in the browser first. The bots type nonsense on purpose.
 */
import { botAction, botNames } from "../src/bots/bot.ts";

const [code, count = "3", url = "http://localhost:5173"] = process.argv.slice(2);
if (!code) {
	console.error("Usage: node scripts/bots.mjs CODE [how many] [url]");
	process.exit(1);
}

for (let i = 0; i < Number(count); i++) {
	const ws = new WebSocket(`${url.replace(/^http/, "ws")}/api/rooms/${code.toUpperCase()}/ws`);
	let view = null;
	let offset = 0;
	ws.onopen = () =>
		ws.send(JSON.stringify({ t: "join", name: `${botNames[i % botNames.length]} Bot` }));
	ws.onmessage = (e) => {
		if (e.data === "pong") {
			return;
		}
		const m = JSON.parse(e.data);
		if (m.t === "error") {
			console.log(`Bot ${i + 1}: ${m.text}`);
		}
		if (m.t !== "view") {
			return;
		}
		view = m.v;
		offset = view.now - Date.now();
	};
	ws.onclose = (e) => {
		console.log(`Bot ${i + 1} left: ${e.reason || e.code}`);
		clearInterval(timer);
	};
	const timer = setInterval(() => {
		if (!view || ws.readyState !== WebSocket.OPEN) {
			return;
		}
		// Think for a moment, like a person would, except in the shower.
		if (!view.phase.name.startsWith("game:shower") && Math.random() < 0.7) {
			return;
		}
		const a = botAction(view, Math.random, Date.now() + offset);
		if (a) {
			ws.send(JSON.stringify({ t: "act", a }));
		}
	}, 200);
	setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), 8000).unref();
}
