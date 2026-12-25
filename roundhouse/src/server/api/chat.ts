import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { validator } from "hono/validator";
import { Again, Change, Edit, imageTypes, Rate, Say, Start, Undo } from "../../shared/chat.ts";
import { Chats } from "../chat/chat.ts";
import type { Hub } from "../hub.ts";
import { body } from "./check.ts";

const search = validator("query", (value) => ({ q: typeof value.q === "string" ? value.q : undefined }));
const done = { ok: true } as const;

export function chat(hub: Hub) {
	const chats = new Chats(hub);
	const routes = new Hono()
		.use(
			bodyLimit({
				maxSize: 64 * 1024 * 1024,
				onError: (c) => c.json({ error: "That is too much to send at once." }, 413),
			}),
		)
		.get("/", search, (c) => c.json(chats.list(c.req.valid("query").q)))
		.post("/", body(Start), (c) => c.json(chats.start(c.req.valid("json"))))
		.get("/:id", (c) => c.json(chats.thread(c.req.param("id"))))
		.patch("/:id", body(Change), (c) => {
			chats.change(c.req.param("id"), c.req.valid("json"));
			return c.json(done);
		})
		.delete("/:id", async (c) => {
			await chats.remove(c.req.param("id"));
			return c.json(done);
		})
		.post("/:id/restore", (c) => {
			chats.restore(c.req.param("id"));
			return c.json(done);
		})
		.post("/:id/messages", body(Say), (c) => {
			chats.say(c.req.param("id"), c.req.valid("json"));
			return c.json(done);
		})
		.post("/:id/edit", body(Edit), (c) => c.json(chats.edit(c.req.param("id"), c.req.valid("json").text)))
		.post("/:id/again", body(Again), (c) => c.json(chats.again(c.req.param("id"), c.req.valid("json"))))
		.post("/:id/undo", body(Undo), async (c) => {
			await chats.undo(c.req.param("id"), c.req.valid("json").cut);
			return c.json(done);
		})
		.post("/:id/stop", async (c) => {
			await chats.stop(c.req.param("id"));
			return c.json(done);
		})
		.post("/:id/messages/:message/rating", body(Rate), (c) => {
			chats.rate(c.req.param("id"), Number(c.req.param("message")), c.req.valid("json").rating);
			return c.json(done);
		})
		.get("/:id/messages/:message/behind", (c) =>
			c.json(chats.behind(c.req.param("id"), Number(c.req.param("message")))),
		)
		.get("/:id/messages/:message/images/:index", (c) => {
			const { id, message, index } = c.req.param();
			const image = chats.image(id, Number(message), Number(index));
			// Only what we took in ourselves, so nothing here can be run by the browser as a page.
			const mime = imageTypes.find((type) => type === image.mime) ?? "application/octet-stream";
			return c.body(Buffer.from(image.data, "base64"), 200, {
				"content-type": mime,
				"cache-control": "private, max-age=31536000, immutable",
			});
		});
	routes.onError((error, c) => {
		if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
		throw error;
	});
	return routes;
}
