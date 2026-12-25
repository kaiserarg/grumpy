// What the hub is doing with what is left: the mode, one line about it, and the limit that is closest.
import { useCallback } from "react";
import { Link } from "react-router";
import type { LiveEvent } from "../shared/live.ts";
import { type Mode, modeNames } from "../shared/llm.ts";
import { api, read, useEvents, useLive } from "./lib/data.ts";
import { Meter, type Option, Select, say } from "./ui/index.tsx";
import "./Mode.css";

const notes: Record<Mode, string> = {
	auto: "Paces itself, so nothing runs out early or goes to waste",
	best: "Quality first",
	thrifty: "Cost first",
	local: "Never leaves this machine",
	off: "Uses exactly the model you choose",
};
const options = (Object.keys(modeNames) as Mode[]).map(
	(id): Option<Mode> => ({ id, label: modeNames[id], note: notes[id] }),
);

export function ModePicker() {
	const now = useLive(["usage", "now"], ["usage", "quotas", "settings"], () => read(api.usage.now.$get()));
	const change = (mode: Mode) =>
		read(api.quotas.mode.$put({ json: { mode } })).catch((error: Error) => say(error.message));
	if (!now.data) return null;
	const { mode, line, tightest } = now.data;
	const share = tightest ? (tightest.used + tightest.held) / tightest.amount : 0;
	return (
		<div className="mode">
			<Select label="Mode" options={options} value={mode} onChange={change} />
			<p aria-live="polite">{line}</p>
			{tightest && (
				<Link to="/usage" aria-label={`Usage. ${tightest.label}: ${tightest.words}`}>
					<Meter
						label={tightest.label}
						words={`${Math.min(100, Math.round(share * 100))}%`}
						used={share}
						ahead={tightest.forecast.known ? tightest.forecast.expected / tightest.amount : undefined}
					/>
				</Link>
			)}
		</div>
	);
}

/** The foot of the rail. It is on every page, so it also says when a limit is reached. */
export function ModeFoot() {
	useEvents(
		useCallback((event: LiveEvent) => {
			const warning = event.topic === "quotas" && (event.data as { warning?: string } | undefined)?.warning;
			if (warning) say(warning);
		}, []),
	);
	return (
		<div className="foot">
			<ModePicker />
		</div>
	);
}
