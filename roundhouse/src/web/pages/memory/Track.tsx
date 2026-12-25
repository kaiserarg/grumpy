import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { Slider, SliderThumb, SliderTrack } from "react-aria-components";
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

/** The commits of a branch as stops on a line. Move along it, and the memory follows. */
export function Track(props: { stops: Stop[]; at: number; go: (at: number) => void }) {
	const { stops, at, go } = props;
	const last = stops.length - 1;
	const here = stops[at]!;
	const words = here.commit ? `${here.commit.slice(0, 7)} ${here.subject}` : here.subject;
	return (
		<div className="memory-track">
			<IconButton label="One commit back" onPress={() => go(at - 1)} isDisabled={at === 0}>
				<CaretLeft size={18} />
			</IconButton>
			<Slider
				className="slider"
				aria-label="Commit"
				minValue={0}
				maxValue={Math.max(1, last)}
				value={at}
				onChange={(value) => go(Math.min(last, value as number))}
				isDisabled={last === 0}
			>
				<SliderTrack className="rail-line">
					<span className="gone" style={{ width: last ? `${(at / last) * 100}%` : 0 }} />
					{stops.map((stop, i) => (
						<span
							key={stop.commit ?? "now"}
							className={`stop ${stop.did || i === last ? "big" : ""} ${i <= at ? "past" : ""} ${stop.doubt ? "doubt" : ""}`}
							style={{ left: last ? `${(i / last) * 100}%` : 0 }}
						/>
					))}
					<SliderThumb className="thumb" aria-valuetext={here.did ? `${words}: ${here.did}` : words} />
				</SliderTrack>
			</Slider>
			<IconButton label="One commit on" onPress={() => go(at + 1)} isDisabled={at === last}>
				<CaretRight size={18} />
			</IconButton>
			<p className="where" aria-live="polite">
				{here.commit && <code>{here.commit.slice(0, 7)}</code>}
				<strong>{here.subject}</strong>
				{here.on && <span className="quiet">{ago(here.on)}</span>}
				<span className="did">{here.did}</span>
			</p>
		</div>
	);
}
