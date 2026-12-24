import { cn } from "@/lib/utils";
import { reveal } from "./exact";

/**
 * Text from an agent or a server, exactly as stored: characters that can't be seen are named, and letters
 * stand in the order they are stored in, so right-to-left ones can't rearrange the rest.
 */
export function Exact({
	children,
	keep,
	className,
}: {
	children: string;
	keep?: string;
	className?: string;
}) {
	return (
		<span dir="ltr" className={cn("wrap-anywhere [unicode-bidi:bidi-override]", className)}>
			{reveal(children, keep).map((part, index) =>
				part.hidden ? (
					<Unseen key={index}>{part.text}</Unseen>
				) : (
					part.text
				),
			)}
		</span>
	);
}

/** A name in a box, for something the eye would miss. */
export function Unseen({ children }: { children: string }) {
	return (
		<span
			title="A character that can't be seen"
			className="mx-px rounded-sm border border-current px-0.5 font-mono text-[0.75em] font-medium"
		>
			{children}
		</span>
	);
}

/** A value of a database column. `NULL` and empty text look different from the words. */
export function Value({ children }: { children: string | null | undefined }) {
	if (children === undefined) return <span className="italic">not shown</span>;
	if (children === null) return <span className="italic">NULL</span>;
	if (children === "") return <span className="italic">empty text</span>;
	return <Exact className="whitespace-pre-wrap">{children}</Exact>;
}
