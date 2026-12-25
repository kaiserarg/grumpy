// Puts the map's files where the host serves them from. Browsers don't read TypeScript.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FILES } from "crosstie/map/server";

const out = join(import.meta.dirname, "dist/page");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const [path, [, read]] of Object.entries(FILES))
	writeFileSync(
		join(out, path === "/" ? "index.html" : path.slice(1)),
		// Only a host has something connected to it.
		read().replace(' href="/connected" hidden', ' href="/connected"'),
	);
