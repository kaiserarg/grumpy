import { Fragment, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Exact, Unseen } from "./Exact";
import { amount } from "./gaps";
import { type Block, fold, type Line } from "./lines";

const SIGNS = { same: " ", removed: "-", added: "+" };
const SPOKEN = { same: null, removed: "Removed: ", added: "Added: " };

/** Lines of a file that change, with a few around them. Unchanged stretches can be opened. */
export function Diff({ lines, label }: { lines: Line[]; label: string }) {
	const blocks = useMemo(() => fold(lines), [lines]);
	const last = lines.at(-1);
	const digits = String(Math.max(last?.before ?? 0, last?.after ?? 0, lines.length)).length;
	return (
		<section
			aria-label={label}
			className="overflow-hidden rounded-md border font-mono text-[0.8125rem] leading-relaxed"
			style={{ "--gutter": `${digits + 2}ch` } as React.CSSProperties}
		>
			{blocks.map((block) => {
				const first = block.lines[0] as Line;
				return <Lines key={`${first.type}${first.before ?? first.after}`} block={block} />;
			})}
		</section>
	);
}

function Lines({ block }: { block: Block }) {
	const [open, setOpen] = useState(!block.hidden);
	if (!open) {
		return (
			<Button
				variant="ghost"
				className="h-9 w-full justify-start rounded-none bg-muted/60 font-sans text-muted-foreground"
				onClick={() => setOpen(true)}
			>
				Show {amount(block.lines.length, "unchanged line")}
			</Button>
		);
	}
	return block.lines.map((line) => (
		<OneLine key={`${line.type}${line.before ?? line.after}`} line={line} />
	));
}

function OneLine({ line }: { line: Line }) {
	const { type, text, changed } = line;
	const body = text.endsWith("\n") ? text.slice(0, -1) : text;
	// A change in spaces at the end of a line would look like no change at all.
	const end = type === "same" ? "" : (body.match(/[ \t]+$/)?.[0] ?? "");
	const shown = end ? body.slice(0, -end.length) : body;
	const [from, to] = changed ?? [0, 0];
	return (
		<div
			data-line={type}
			className={cn(
				"flex",
				type === "added" && "bg-added text-added-foreground",
				type === "removed" && "bg-removed text-removed-foreground",
			)}
		>
			<span
				aria-hidden
				className={cn(
					"w-(--gutter) shrink-0 border-r pr-[1ch] text-right select-none",
					type === "same" && "text-muted-foreground",
				)}
			>
				{line.after ?? line.before}
			</span>
			<span aria-hidden className="w-[3ch] shrink-0 text-center font-semibold select-none">
				{SIGNS[type]}
			</span>
			<span className="min-w-0 flex-1 pr-2 whitespace-pre-wrap [tab-size:4]">
				{SPOKEN[type] && <span className="sr-only">{SPOKEN[type]}</span>}
				{[
					["start", shown.slice(0, from), false] as const,
					["changed", shown.slice(from, to), true] as const,
					["end", shown.slice(Math.max(from, to)), false] as const,
				].map(([key, part, marked]) => (
					<Fragment key={key}>
						{part && (
							<Exact
								keep={"\t"}
								className={marked ? "font-semibold underline decoration-2 underline-offset-4" : ""}
							>
								{part}
							</Exact>
						)}
					</Fragment>
				))}
				{end && <Unseen>{nameEnd(end)}</Unseen>}
				{!text.endsWith("\n") && (
					<span className="block font-sans text-xs italic">No line break at the end</span>
				)}
			</span>
		</div>
	);
}

function nameEnd(end: string) {
	const tabs = end.split("\t").length - 1;
	const spaces = end.length - tabs;
	return [spaces && amount(spaces, "space"), tabs && amount(tabs, "tab")]
		.filter(Boolean)
		.join(", ");
}
