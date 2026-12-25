import type { Hub } from "../../src/server/hub.ts";
import type { Decision, Part } from "../../src/shared/llm.ts";

/** A few conversations. "demo" has a bit of everything an answer can hold. */
export function conversations(hub: Hub) {
	const ago = (hours: number) => new Date(hub.now().getTime() - hours * 3_600_000).toISOString();
	const talk = (id: string, title: string, hours: number, stays = 0) =>
		hub.db.run(
			"INSERT INTO conversations (id, title, private, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
			id,
			title,
			stays,
			ago(hours + 1),
			ago(hours),
		);
	const ask = (id: string, hours: number, text: string) =>
		hub.db.run(
			"INSERT INTO messages (conversation, body, created_at) VALUES (?, ?, ?)",
			id,
			JSON.stringify({ role: "user", content: [{ type: "text", text }] }),
			ago(hours),
		);
	const answer = (
		id: string,
		hours: number,
		model: string,
		why: string,
		cost: number,
		ms: number,
		...content: Part[]
	) => {
		const decision: Decision = {
			id: `${id}-${hours}`,
			kind: "code",
			mode: "auto",
			chosen: model,
			why,
			considered: [
				{ model, score: 0.82 },
				{ model: "anthropic/claude-haiku-5-5", score: 0.61 },
				{ model: "ollama/qwen3:1.7b", score: 0, out: "Its memory is too short for this conversation." },
			].filter((one, i) => !i || one.model !== model),
		};
		const { id: ledger } = hub.db.run(
			`INSERT INTO ledger (at, model, provider, who_type, who_id, kind, mode, input, output, cache_read, cost, paid,
				first_ms, total_ms, status) VALUES (?, ?, ?, 'chat', ?, 'code', 'auto', 1840, 912, 1200, ?, ?, 640, ?, 'ok')`,
			ago(hours),
			model,
			model.split("/")[0]!,
			id,
			cost,
			+!!cost,
			ms,
		);
		hub.db.run(
			"INSERT INTO messages (conversation, body, decision, ledger, model, ms, stop, created_at) VALUES (?, ?, ?, ?, ?, ?, 'end', ?)",
			id,
			JSON.stringify({ role: "assistant", content }),
			JSON.stringify(decision),
			ledger,
			model,
			ms,
			ago(hours),
		);
	};
	talk("demo", "Why does my SQLite query get slower every week?", 1);
	ask(
		"demo",
		1.2,
		"Why does my SQLite query get slower every week? It reads the last 50 events of a user, and there are about 4 million rows.\n\nSELECT * FROM events WHERE user_id = ? ORDER BY at DESC LIMIT 50",
	);
	answer(
		"demo",
		1.2,
		"anthropic/claude-opus-5-6",
		"Best at code for you, and 62% of this week's quota is left.",
		0.0231,
		8420,
		{ type: "thinking", text: "Probably no index that covers both columns. Check EXPLAIN QUERY PLAN first." },
		{
			type: "text",
			text: `The query itself is fine. Without an index that covers **both** columns, SQLite reads every event of that user and sorts them, only to keep 50. Each week there are more to sort.

## Check it first

\`\`\`sql
EXPLAIN QUERY PLAN
SELECT * FROM events WHERE user_id = 7 ORDER BY at DESC LIMIT 50;
\`\`\`

If it says \`USE TEMP B-TREE FOR ORDER BY\`, that is the problem.

## Fix it

1. Add one index with the filter first and the sort second:

   \`\`\`sql
   CREATE INDEX events_user_at ON events (user_id, at DESC);
   \`\`\`

2. Run \`ANALYZE\` once, so the planner knows the new index is worth using.
3. Drop the old index on \`user_id\` alone. The new one does its work too.

What to expect with 4 million rows:

| Plan | Rows read | Time |
|---|--:|--:|
| No index | 4,000,000 | 900 ms |
| Index on \`user_id\` | 38,000 | 45 ms |
| Index on \`user_id, at\` | 50 | 0.2 ms |

These are rough: measure on your own data. The [query planner documentation](https://www.sqlite.org/queryplanner.html) explains why the order of the columns matters.`,
		},
	);
	ask("demo", 1, "It works. Can I do this without blocking writes?");
	answer(
		"demo",
		1,
		"ollama/qwen3:1.7b",
		"A quick question, and this machine can answer it for free.",
		0,
		2310,
		{
			type: "text",
			text: "Not quite. SQLite has one writer at a time, and `CREATE INDEX` is a write, so others wait until it is done. For 4 million rows that takes a few seconds.\n\n- With **WAL mode**, reads go on meanwhile.\n- Set `busy_timeout` so that waiting writes don't fail.\n- Do it when it is quiet.",
		},
	);
	talk("trip", "Three days in Basel with a five year old", 27);
	ask("trip", 27, "Three days in Basel with a five year old, by train from Lyon. What would you do?");
	answer("trip", 27, "openrouter/deepseek/deepseek-v4.1-flash", "Good at writing, and cheap.", 0.0004, 4100, {
		type: "text",
		text: "Keep one big thing a day: the zoo, the river ferries, and the toy museum.",
	});
	talk("letter", "Rewrite this letter to the landlord so it is firm but polite", 75, 1);
	ask("letter", 75, "Rewrite this letter to the landlord so it is firm but polite");
	talk("regex", "A regular expression for Swiss postcodes", 24 * 40);
	ask("regex", 24 * 40, "A regular expression for Swiss postcodes");
}
