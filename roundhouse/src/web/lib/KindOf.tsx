// What kind of work something was taken for, with the way to say that it was another.
import { Kind, kindNames } from "../../shared/llm.ts";
import { Select, say } from "../ui/index.tsx";
import { api, read } from "./data.ts";

const options = Kind.options
	// A request is an agent's step because it brings tools, not because of its words.
	.filter((id) => id !== "agent")
	.map((id) => ({ id, label: kindNames[id] }));

export function KindOf(props: {
	kind: Kind;
	/** The answer, or the text that was tried out. Without either there is nothing to remember it by. */
	of: { ledger: number } | { text: string } | null;
	onChange: () => void;
}) {
	const { kind, of } = props;
	if (!of || kind === "agent") return kindNames[kind];
	const change = async (to: Kind) => {
		if (to === kind) return;
		try {
			await read(api.routing.corrections.$post({ json: { ...of, kind: to } }));
			say(`From now on, requests like this count as ${kindNames[to].toLowerCase()}.`);
			props.onChange();
		} catch (error) {
			say(error instanceof Error ? error.message : String(error));
		}
	};
	return <Select label="Kind of work" hideLabel options={options} value={kind} onChange={change} />;
}
