import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { Hub } from "../hub.ts";

/** One stream per open page with everything that changes. */
export const events = (hub: Hub) =>
	new Hono().get("/", (c) =>
		streamSSE(c, async (stream) => {
			const stop = hub.bus.listen((event) => void stream.writeSSE({ data: JSON.stringify(event) }));
			const ended = new Promise<void>((resolve) => {
				stream.onAbort(resolve);
				hub.closing.addEventListener("abort", () => resolve(), { once: true });
			});
			const beat = setInterval(() => void stream.writeSSE({ event: "beat", data: "" }), 20_000);
			await stream.writeSSE({ event: "beat", data: "" });
			await ended;
			clearInterval(beat);
			stop();
		}),
	);
