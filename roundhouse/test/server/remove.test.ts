import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { removeFolder } from "../../src/server/remove.ts";
import { until } from "./board.ts";

test("a folder goes away although something still writes in it for a moment", async () => {
	const path = mkdtempSync(join(tmpdir(), "remove-"));
	const writer = spawn(
		"sh",
		["-c", 'n=0; while :; do n=$((n+1)); mkdir -p "$0/a"; echo > "$0/a/$n"; done', path],
		{
			stdio: "ignore",
		},
	);
	onTestFinished(() => void writer.kill("SIGKILL"));
	await until("it writes", () => existsSync(join(path, "a", "200")));
	setTimeout(() => writer.kill("SIGKILL"), 200);
	await removeFolder(path); // Failed with ENOTEMPTY when it was tried only once.
	// The writer may have made it again just after it went.
	await until("the writer is gone", () => writer.signalCode);
	await removeFolder(path);
	expect(existsSync(path)).toBe(false);
}, 60_000);
