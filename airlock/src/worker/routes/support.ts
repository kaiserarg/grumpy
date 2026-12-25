import { Hono } from "hono";
import { messageInput } from "../../shared/support";
import { newId } from "../crypto";
import { background, sendMessageAlert } from "../email";
import { type AppEnv, body, fail } from "../http";
import { address, countTry } from "../limit";
import { maybeSignedIn } from "../session";

export const support = new Hono<AppEnv>();

/** Also for people who can't sign in, as they may need help the most. */
support.post("/", maybeSignedIn, async (c) => {
	const input = await body(c, messageInput);
	const user = c.get("user") as AppEnv["Variables"]["user"] | undefined;
	const email = user?.email ?? input.email ?? fail(400, "Enter a valid email");
	await countTry(
		c,
		{ key: `support:${address(c)}`, max: 5, minutes: 60 },
		// Many addresses together can't bury the owner either.
		{ key: "support", max: 200, minutes: 60 },
	);
	await c.env.DB.prepare(
		"INSERT INTO support_messages (id, user_id, email, text, created_at) VALUES (?, ?, ?, ?, ?)",
	)
		.bind(newId(), user?.id ?? null, email, input.text, Date.now())
		.run();
	background(sendMessageAlert(c));
	return c.json({ answerTo: email }, 201);
});
