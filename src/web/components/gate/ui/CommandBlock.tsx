import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/** Something to paste elsewhere, whole and exact, with a button that copies it. */
export function CommandBlock({ command, label }: { command: string; label: string }) {
	const text = useRef<HTMLElement>(null);
	const [result, setResult] = useState<"copied" | "select" | null>(null);

	useEffect(() => {
		if (!result) return;
		const timer = setTimeout(() => setResult(null), 4000);
		return () => clearTimeout(timer);
	}, [result]);

	async function copy() {
		try {
			await navigator.clipboard.writeText(command);
			setResult("copied");
		} catch {
			// Not allowed here, so leave it selected for the person to copy.
			if (text.current) getSelection()?.selectAllChildren(text.current);
			setResult("select");
		}
	}

	return (
		<figure className="overflow-hidden rounded-md border bg-muted/50">
			<figcaption className="flex items-center justify-between gap-2 border-b py-1 pr-1 pl-3 text-xs text-muted-foreground">
				{label}
				<Button size="sm" variant="ghost" onClick={copy} aria-label={`Copy: ${label}`}>
					{result === "copied" ? <Check /> : <Copy />}
					{result === "copied" ? "Copied" : "Copy"}
				</Button>
			</figcaption>
			<pre className="px-3 py-2.5 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap wrap-anywhere">
				<code ref={text}>{command}</code>
			</pre>
			<span role="status" className="sr-only">
				{result === "copied" && "Copied"}
			</span>
			{result === "select" && (
				<p className="border-t px-3 py-2 text-xs text-muted-foreground">
					Your browser didn't allow copying. The text is selected, so copy it yourself.
				</p>
			)}
		</figure>
	);
}
