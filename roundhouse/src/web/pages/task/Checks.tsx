import { useLayoutEffect, useRef, useState } from "react";
import type { Landing, Project } from "../../../shared/board.ts";
import { ago, duration } from "../../lib/words.ts";
import { Empty, Lamp, Select, type State } from "../../ui/index.tsx";
import { useOutput } from "./data.ts";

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
			<Empty>
				{project.checks.trim() ? (
					<>
						When an agent says it is done, this runs on its work merged with {project.target}:{" "}
						<code className="commands">{project.checks.trim()}</code>
					</>
				) : (
					"This project has no checks. Add the commands that must pass before anything lands, in the project's settings on the board."
				)}
			</Empty>
		);
	}
	const [state, said] = words(one);
	const took = one.startedAt && one.endedAt ? Date.parse(one.endedAt) - Date.parse(one.startedAt) : null;
	return (
		<div className="task-checks">
			<div className="bar">
				<p>
					<Lamp state={state}>{said}</Lamp>{" "}
					<span className="quiet dense">
						{[took !== null && duration(took), ago(one.endedAt ?? one.createdAt)].filter(Boolean).join(", ")}
					</span>
				</p>
				{all.length > 1 && (
					<Select
						label="Which checks"
						hideLabel
						value={String(one.id)}
						onChange={setChosen}
						options={all.map((other) => ({
							id: String(other.id),
							label: `${words(other)[1]}, ${ago(other.createdAt)}`,
						}))}
					/>
				)}
			</div>
			{one.note && <p>{one.note}</p>}
			<Output key={one.id} landing={one} />
		</div>
	);
}

function Output({ landing }: { landing: Landing }) {
	const text = useOutput(landing);
	const pane = useRef<HTMLPreElement>(null);
	const stick = useRef(true);
	useLayoutEffect(() => {
		// The end is where a failure is.
		if (pane.current && stick.current) pane.current.scrollTop = pane.current.scrollHeight;
	}, [text]);
	if (text === null) return <div aria-busy="true" />;
	if (!text.trim()) {
		return <p className="quiet">{landing.endedAt ? "It wrote nothing." : "Nothing written yet."}</p>;
	}
	return (
		<pre
			className="out whole"
			ref={pane}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it
			tabIndex={0}
			onScroll={({ currentTarget: at }) => {
				stick.current = at.scrollHeight - at.scrollTop - at.clientHeight < 48;
			}}
		>
			{text.trimEnd()}
		</pre>
	);
}
