// Makes the key that opens the host, and hands it to it. It is shown once: put it in a password manager.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const key = randomBytes(24).toString("base64url");
if (process.argv.includes("--local"))
	writeFileSync(join(import.meta.dirname, ".dev.vars"), `KEY=${key}\n`, { mode: 0o600 });
else {
	// Not as an argument: those can be seen by every program on this machine.
	const { status } = spawnSync("wrangler", ["secret", "put", "KEY"], {
		input: key,
		stdio: ["pipe", "inherit", "inherit"],
	});
	if (status !== 0) process.exit(status ?? 1);
}
console.log(`\nYour key: ${key}\nKeep it in your password manager. Whoever has it can read everything.`);
