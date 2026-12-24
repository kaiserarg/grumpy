import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** Counts down to `until`, in milliseconds since 1970. Calls `onEnd` once, when it gets there. */
export function TimeLeft({
	until,
	ended = "Expired",
	onEnd,
	className,
}: {
	until: number;
	/** What to show afterwards. */
	ended?: string;
	onEnd?: () => void;
	className?: string;
}) {
	const [now, setNow] = useState(Date.now);
	const end = useRef(onEnd);
	useEffect(() => {
		end.current = onEnd;
	});

	useEffect(() => {
		let timer: ReturnType<typeof setTimeout>;
		const tick = () => {
			const at = Date.now();
			setNow(at);
			if (at >= until) end.current?.();
			// On the change of the second shown, so the numbers move evenly.
			else timer = setTimeout(tick, (until - at) % 1000 || 1000);
		};
		tick();
		return () => clearTimeout(timer);
	}, [until]);

	const left = until - now;
	return (
		<time
			dateTime={new Date(until).toISOString()}
			className={cn("tabular-nums", left <= 0 && "text-muted-foreground", className)}
		>
			{left <= 0 ? ended : clock(Math.ceil(left / 1000))}
		</time>
	);
}

function clock(seconds: number) {
	const two = (value: number) => String(value).padStart(2, "0");
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}:${two(seconds % 60)}`;
	return `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}
