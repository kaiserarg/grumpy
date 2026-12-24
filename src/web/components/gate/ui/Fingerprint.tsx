import { cn } from "@/lib/utils";

/** A key's id or a hash, in groups of four that two people can read to each other. */
export function Fingerprint({ value, className }: { value: string; className?: string }) {
	return (
		<span className={cn("inline-flex flex-wrap gap-x-2 font-mono text-[0.92em]", className)}>
			{(value.match(/.{1,4}/gu) ?? []).map((group, at) => (
				// Groups can be the same, and their order never changes.
				// biome-ignore lint/suspicious/noArrayIndexKey: see above
				<span key={at}>{group} </span>
			))}
		</span>
	);
}
