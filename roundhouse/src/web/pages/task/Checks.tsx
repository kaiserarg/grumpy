import { useState } from "react";
import type { Landing, Project } from "../../../shared/board.ts";
import { ago, duration } from "../../lib/words.ts";
import { Empty, Lamp, Loading, Select, type State } from "../../ui/index.tsx";
import { useEnd, useOutput } from "./data.ts";

function words({ state, land, reason }: Landing): [State, string] {
	if (state === "waiting") return ["idle", "Waits for its turn"];
	if (state === "checking") return ["work", land ? "Checking, then landing" : "Checking"];
	if (state === "passed") return ["go", "Passed"];
	if (state === "landed") return ["go", "Passed and landed"];
	if (state === "stopped") return ["idle", "Stopped"];
	const why = {
		conflict: "Doesn't merge",
		setup: "The setup command failed",
		checks: "Failed",
		time: "Took too long",
		git: "Git failed",
	};
	return ["halt", reason ? why[reason] : "Failed"];
}

export function Checks({ landings, project }: { landings: Landing[]; project: Project }) {
	const [chosen, setChosen] = useState<string | null>(null);
	const all = [...landings].sort((a, b) => b.id - a.id);
	const one = all.find(({ id }) => String(id) === chosen) ?? all[0];
	if (!one) {
		return (
			<div className="p-4">
				<Empty>
					{project.checks.trim() ? (
						<>
							When an agent says it is done, this runs on its work merged with {project.target}:
							<code className="mt-2 block whitespace-pre-wrap text-foreground">{project.checks.trim()}</code>
						</>
					) : (
						"This project has no checks. Add the commands that must pass before anything lands, in the project's settings on the board."
					)}
				</Empty>
			</div>
		);
	}
	const [state, said] = words(one);
	const took = one.startedAt && one.endedAt ? Date.parse(one.endedAt) - Date.parse(one.startedAt) : null;
	return (
		<div className="flex flex-col @4xl:h-full">
			<div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-1.5">
				<Lamp state={state} className="font-medium">
					{said}
				</Lamp>
				<span className="text-muted-foreground">
					{[took !== null && duration(took), ago(one.endedAt ?? one.createdAt)].filter(Boolean).join(", ")}
				</span>
				{all.length > 1 && (
					<Select
						label="Which checks"
						hideLabel
						small
						className="ml-auto w-auto min-w-0"
						value={String(one.id)}
						onChange={setChosen}
						options={all.map((other) => ({
							id: String(other.id),
							label: `${words(other)[1]}, ${ago(other.createdAt)}`,
						}))}
					/>
				)}
				{one.note && <p className="wrap-anywhere w-full pb-1">{one.note}</p>}
			</div>
			<Output key={one.id} landing={one} />
		</div>
	);
}

function Output({ landing }: { landing: Landing }) {
	const text = useOutput(landing);
	// The end is where a failure is.
	const { pane, scrolled } = useEnd<HTMLPreElement>();
	if (text === null)
		return (
			<div className="p-4">
				<Loading />
			</div>
		);
	if (!text.trim()) {
		return (
			<p className="p-4 text-muted-foreground">
				{landing.endedAt ? "It wrote nothing." : "Nothing written yet."}
			</p>
		);
	}
	return (
		<pre
			className="wrap-anywhere min-h-0 flex-1 overflow-auto whitespace-pre-wrap px-4 py-3 text-[0.8125rem]/relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @max-4xl:max-h-[70dvh]"
			ref={pane}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it
			tabIndex={0}
			onScroll={scrolled}
		>
			{text.trimEnd()}
		</pre>
	);
}
