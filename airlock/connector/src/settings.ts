import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Policy, policySchema } from "../../src/gate/policy.ts";
import type { Settings } from "./executor.ts";

const isLocal = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
/** What goes to the service is signed but not encrypted by us, so it has to be HTTPS. */
const service = z.url().refine((text) => {
	const url = new URL(text);
	return url.protocol === "https:" || (url.protocol === "http:" && isLocal(url));
}, "The service's address must start with https://");

// Strict, so that a misspelled setting is an error and not silently the default.
const settingsSchema = z.strictObject({
	serverId: z.string().min(1).max(64),
	service,
	workspaceKey: z.string().min(1),
	folders: z.array(z.string().startsWith("/")).default([]),
	databases: z
		.record(z.string(), z.object({ readUrl: z.string(), writeUrl: z.string() }))
		.default({}),
	dockerSocket: z.string().nullable().default(null),
	devices: z
		.array(z.object({ key: z.string(), publicKey: z.string(), name: z.string() }))
		.default([]),
	stateFolder: z.string().startsWith("/"),
}) satisfies z.ZodType<Settings>;

/** connector.json. Throws when it is missing or wrong, without repeating passwords in the message. */
export async function readSettings(configFolder: string): Promise<Settings> {
	const file = join(configFolder, "connector.json");
	let value: unknown;
	try {
		value = JSON.parse(await readFile(file, "utf8"));
	} catch (error) {
		const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
		throw new Error(
			missing ? `There is no ${file}. Run "airlock enroll" first` : `Can't read ${file}`,
		);
	}
	const parsed = settingsSchema.safeParse(value);
	if (parsed.success) return parsed.data;
	const issue = parsed.error.issues[0];
	throw new Error(`${file}: ${issue?.path.join(".")}: ${issue?.message}`);
}

/** Stands in for a policy file that can't be read: nothing may happen until its owner has mended it. */
const NOTHING: Policy = policySchema.parse({
	version: 1,
	rules: [{ id: "unreadable-policy", outcome: "never" }],
});

/** This server's own rules. `problem` says what is wrong with the file, and then nothing is allowed. */
export async function readPolicy(
	configFolder: string,
): Promise<{ policy: Policy; problem: string | null }> {
	const file = join(configFolder, "policy.json");
	try {
		const parsed = policySchema.strict().safeParse(JSON.parse(await readFile(file, "utf8")));
		if (parsed.success) return { policy: parsed.data, problem: null };
		const issue = parsed.error.issues[0];
		return { policy: NOTHING, problem: `${file}: ${issue?.path.join(".")}: ${issue?.message}` };
	} catch {
		return { policy: NOTHING, problem: `${file} is missing or isn't JSON` };
	}
}
