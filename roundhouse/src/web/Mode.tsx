// What the hub is doing with what is left: the mode, one line about it, and the limit that is closest.
import { cn } from "cn";
import { useCallback } from "react";
import { Link } from "react-router";
import type { LiveEvent } from "../shared/live.ts";
import { type Mode, modeNames } from "../shared/llm.ts";
import { api, read, useEvents, useLive } from "./lib/data.ts";
import { Meter, type Option, Select, say } from "./ui/index.tsx";

const notes: Record<Mode, string> = {
	auto: "Paces itself, so nothing runs out early or goes to waste",
	best: "Quality first",
	thrifty: "Cost first",
	local: "Never leaves this machine",
	off: "Uses exactly the model you choose",
};
export const modeOptions = (Object.keys(modeNames) as Mode[]).map(
	(id): Option<Mode> => ({ id, label: modeNames[id], note: notes[id] }),
);

/** The mode and one line about what it means now. `small`, in the sidebar, has the limit that is closest too. */
export function ModePicker({ small }: { small?: boolean }) {
	const now = useLive(["usage", "now"], ["usage", "quotas", "settings"], () => read(api.usage.now.$get()));
	const change = (mode: Mode) =>
		read(api.quotas.mode.$put({ json: { mode } })).catch((error: Error) => say(error.message));
	if (!now.data) return null;
	const { mode, line, tightest } = now.data;
	const share = tightest ? (tightest.used + tightest.held) / tightest.amount : 0;
	return (
		<div data-slot="mode" className={cn("grid grid-cols-[minmax(0,1fr)] gap-3", small && "text-xs")}>
			{small && tightest && (
				<Link to="/usage" className="block rounded-md focus-visible:outline-2">
					<Meter
						label={tightest.label}
						words={`${Math.min(100, Math.round(share * 100))}%`}
						used={share}
						ahead={tightest.forecast.known ? tightest.forecast.expected / tightest.amount : undefined}
					/>
				</Link>
			)}
			<div className="grid gap-1.5">
				<Select
					label="Mode"
					hideLabel={small}
					small={small}
					options={modeOptions}
					value={mode}
					onChange={change}
				/>
				<p aria-live="polite" className="text-muted-foreground">
					{line}
				</p>
			</div>
		</div>
	);
}

/** Says when a limit is reached, whatever page is open. */
export const useWarnings = () =>
	useEvents(
		useCallback((event: LiveEvent) => {
			const warning = event.topic === "quotas" && (event.data as { warning?: string } | undefined)?.warning;
			if (warning) say(warning);
		}, []),
	);
