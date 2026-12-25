import { cn } from "@/lib/utils";

/** Whether a server is connected: a full dot or an empty ring, and the word unless `quiet`. */
export function ServerDot({ online, quiet = false }: { online: boolean; quiet?: boolean }) {
	const word = online ? "Online" : "Offline";
	return (
		<span
			className={cn(
				"inline-flex shrink-0 items-center gap-1.5 text-xs",
				!online && "text-muted-foreground",
			)}
		>
			<span
				aria-hidden
				className={cn(
					"size-2 rounded-full border",
					online ? "border-foreground bg-foreground" : "border-muted-foreground",
				)}
			/>
			<span className={quiet ? "sr-only" : undefined}>{word}</span>
		</span>
	);
}
