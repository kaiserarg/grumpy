import { Hono } from "hono";
import { problemInput } from "../../shared/problems";
import { type AppEnv, body } from "../http";
import { address, countTry } from "../limit";
import { storeProblem } from "../problems";

export const problems = new Hono<AppEnv>();

/** From a page that crashed, whoever was looking at it. */
problems.post("/", async (c) => {
	const problem = await body(c, problemInput);
	await countTry(c, { key: `problem:${address(c)}`, max: 20, minutes: 60 });
	await countTry(c, { key: "problem", max: 2000, minutes: 60 });
	await storeProblem(c.env.DB, "browser", problem);
	return c.json({ ok: true }, 201);
});
