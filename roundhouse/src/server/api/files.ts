import { type Context, Hono } from "hono";
import { Download, FileChange, Idle, OwnFile } from "../../shared/local.ts";
import { FileProblem } from "../engines/files.ts";
import { HubError } from "../engines/hf.ts";
import { localFiles } from "../engines/index.ts";
import type { Hub } from "../hub.ts";
import { body } from "./check.ts";

/** Runs the handler, and answers with words a person can act on when it can't be done. */
async function answer<T>(c: Context, work: () => Promise<T> | T) {
	try {
		return c.json(await work());
	} catch (error) {
		if (error instanceof FileProblem) return c.json({ error: error.message }, error.status);
		if (error instanceof HubError) return c.json({ error: error.message }, 502);
		throw error;
	}
}

export const files = (hub: Hub) => {
	const local = localFiles(hub);
	return new Hono()
		.get("/", async (c) => c.json(await local.all()))
		.get("/search", (c) =>
			answer(c, async () => ({
				repos: await local.search((c.req.query("q") ?? "").slice(0, 200), c.req.raw.signal),
			})),
		)
		.get("/repo", (c) =>
			answer(c, async () => ({ files: await local.repo(c.req.query("repo") ?? "", c.req.raw.signal) })),
		)
		.post("/", body(Download), (c) => {
			const { repo, file } = c.req.valid("json");
			return answer(c, async () => local.one(await local.download(repo, file)));
		})
		.post("/own", body(OwnFile), (c) =>
			answer(c, async () => local.one(await local.own(c.req.valid("json").path))),
		)
		.put("/idle", body(Idle), (c) => {
			hub.db.set("local_idle_minutes", c.req.valid("json").minutes);
			hub.bus.tell("files");
			return c.json({ ok: true });
		})
		.patch("/:id", body(FileChange), (c) =>
			answer(c, async () => {
				await local.change(c.req.param("id"), c.req.valid("json"));
				return local.one(c.req.param("id"));
			}),
		)
		.delete("/:id", (c) =>
			answer(c, async () => {
				await local.remove(c.req.param("id"));
				return { ok: true };
			}),
		)
		.post("/:id/start", (c) =>
			answer(c, async () => {
				const file = await local.one(c.req.param("id"));
				if (file.state !== "ready") throw new FileProblem("This model's file isn't ready yet.", 409);
				// Loading can take minutes. The page follows it on the topic "files".
				local.runner.start(file.id).catch(() => {});
				return local.one(file.id);
			}),
		)
		.post("/:id/stop", (c) =>
			answer(c, async () => {
				await local.runner.stop(c.req.param("id"));
				return local.one(c.req.param("id"));
			}),
		)
		.post("/:id/retry", (c) =>
			answer(c, async () => {
				await local.retry(c.req.param("id"));
				return local.one(c.req.param("id"));
			}),
		)
		.get("/:id/log", (c) => c.json({ lines: local.runner.log(c.req.param("id")) }));
};
