// Another process that writes to the same log: node append-child.ts FOLDER NAME COUNT
import { Git } from "../src/git.ts";
import { Ledger } from "../src/ledger.ts";

const [folder = "", name = "", count = "0"] = process.argv.slice(2);
const git = await Git.open(folder);
const log = await Ledger.open(git);
for (let i = 0; i < Number(count); i++) {
	await log.append([
		{
			t: "piece",
			kind: "fact",
			claim: `${name} ${i}`,
			ties: [],
			from: [],
			at: "",
			on: "2026-07-14T10:00:00.000Z",
			by: { agent: name, trust: "agent" },
		},
	]);
}
// Neither is closed: open handles must not keep a command from ending.
