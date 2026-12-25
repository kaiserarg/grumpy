import { cn } from "cn";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { Slider } from "@/components/ui/slider";
import { ago } from "../../lib/words.ts";
import { IconButton } from "../../ui/index.tsx";

export type Stop = {
	/** Null: the folder as it is now, with what isn't committed yet. */
	commit: string | null;
	subject: string;
	on: string | null;
	/** What this step did to the memory, once it is known. */
	did?: string;
	/** Something can be relied on less since. */
	doubt?: boolean;
};

type Props = { stops: Stop[]; at: number; go: (at: number) => void };

/** The commits of a branch, one step each. Move along it, and the memory follows. */
export function Track({ stops, at, go }: Props) {
	const last = stops.length - 1;
	const here = stops[at]!;
	const words = `${here.commit ? `${here.commit.slice(0, 7)} ` : ""}${here.subject}${here.did ? `: ${here.did}` : ""}`;
	const frame = useRef<HTMLDivElement>(null);
	// The slider reads out its number, and takes no other words for it. A commit is known by its name.
	useEffect(() => {
		frame.current?.querySelector("input")?.setAttribute("aria-valuetext", words);
	});
	return (
		<div className="flex items-center gap-2">
			<IconButton small label="One commit back" onPress={() => go(at - 1)} isDisabled={at === 0}>
				<ChevronLeftIcon />
			</IconButton>
			<div className="relative flex-1" ref={frame}>
				<Slider
					aria-label="Commit"
					// The line is thin, but it is easy to hit.
					className="h-6 data-disabled:opacity-100 [&_[data-slot=slider-thumb]]:z-10 [&_[data-slot=slider-thumb]]:border-foreground [&_[data-slot=slider-range]]:bg-transparent [&_[data-slot=slider-thumb]]:bg-foreground [&_[data-slot=slider-track]]:overflow-visible [&_[data-slot=slider-track]]:bg-border [&_[data-slot=slider-track]]:before:absolute [&_[data-slot=slider-track]]:before:inset-x-0 [&_[data-slot=slider-track]]:before:-inset-y-2.5"
					minValue={0}
					maxValue={Math.max(1, last)}
					value={at}
					onChange={(value) => go(Math.min(last, value as number))}
					isDisabled={last === 0}
				/>
				{/* A mark for each commit that changed something: amber when it put something in doubt. */}
				<div className="pointer-events-none absolute inset-0" aria-hidden="true">
					{stops.map((stop, i) => (
						<span
							key={stop.commit ?? "now"}
							data-slot="stop"
							className={cn(
								"-translate-x-1/2 absolute bottom-0 w-0.5 rounded-full",
								stop.doubt
									? "h-1.5 bg-attention"
									: stop.did
										? "h-1.5 bg-muted-foreground"
										: "h-0.5 bg-border",
							)}
							style={{ left: last ? `${(i / last) * 100}%` : 0 }}
						/>
					))}
				</div>
			</div>
			<IconButton small label="One commit on" onPress={() => go(at + 1)} isDisabled={at === last}>
				<ChevronRightIcon />
			</IconButton>
		</div>
	);
}

/** The commit on show, in words. */
export function Where({ stop }: { stop: Stop }) {
	return (
		<div data-slot="where" className="min-w-0" aria-live="polite">
			<p className="truncate font-medium">{stop.subject}</p>
			<p className="truncate text-muted-foreground text-xs/5">
				{stop.commit && (
					<>
						<code>{stop.commit.slice(0, 7)}</code> {stop.on && ago(stop.on)}
					</>
				)}
				{stop.commit && stop.did && ", "}
				{stop.did}
			</p>
		</div>
	);
}
