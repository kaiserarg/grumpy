import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** What is tested is what would be put online: Wrangler's own bundle, from its own settings. */
export default function build() {
	const cwd = join(import.meta.dirname, "..");
	const quiet = { cwd, stdio: ["ignore", "ignore", "inherit"] as ["ignore", "ignore", "inherit"] };
	execFileSync(process.execPath, ["--no-warnings", "pages.ts"], quiet);
	execFileSync(join(cwd, "node_modules/.bin/wrangler"), ["deploy", "--dry-run", "--outdir", "dist/worker"], {
		...quiet,
		env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
	});
}
