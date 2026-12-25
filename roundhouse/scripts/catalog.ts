// Writes the copy of the catalog that a first start without a network uses: node scripts/catalog.ts && pnpm fix
import { writeFileSync } from "node:fs";
import { type Catalog, readList } from "../src/server/providers/catalog.ts";

const answer = await fetch("https://openrouter.ai/api/v1/models");
if (!answer.ok) throw new Error(`OpenRouter answered ${answer.status}.`);
const at = new Date();
const since = new Date(at.getTime() - 400 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const entries = readList(await answer.json()).filter(
	(entry) =>
		entry.current ||
		(/^(anthropic|openai|google)\//.test(entry.id) && !entry.id.includes(":") && entry.since > since),
);
const file: Catalog = { at: at.toISOString(), entries };
writeFileSync(new URL("../src/server/providers/bundled.json", import.meta.url), JSON.stringify(file));
console.log(`${entries.length} models`);
