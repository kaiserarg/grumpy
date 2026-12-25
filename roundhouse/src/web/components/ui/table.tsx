// shadcn's plain table. Its React Aria one is a grid that takes the arrow keys, which nothing here needs.
import { cn } from "cn";
import type * as React from "react";

/** On a phone each row becomes a few lines: the first cell on its own, the others after it, `data-name` in front. */
const stacked =
	"max-md:block max-md:[&_tbody]:block max-md:[&_thead]:sr-only max-md:[&_tr]:flex max-md:[&_tr]:flex-wrap max-md:[&_tr]:gap-x-4 max-md:[&_tr]:gap-y-1 max-md:[&_tr]:py-3 max-md:[&_td]:p-0 max-md:[&_td:first-child]:w-full max-md:[&_td]:text-left max-md:[&_td[data-name]]:before:text-muted-foreground max-md:[&_td[data-name]]:before:content-[attr(data-name)_'_']";

/** With a `label` the keyboard can reach it to scroll it sideways: for one that is wide and has nothing to focus. */
function Table({
	className,
	label,
	stacks,
	...props
}: React.ComponentProps<"table"> & { label?: string; stacks?: boolean }) {
	return (
		<div
			data-slot="table-container"
			className="relative w-full overflow-x-auto"
			{...(label ? { role: "region", "aria-label": label, tabIndex: 0 } : {})}
		>
			<table
				data-slot="table"
				className={cn("w-full caption-bottom text-sm", stacks && stacked, className)}
				{...props}
			/>
		</div>
	);
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
	return <thead data-slot="table-header" className={cn("[&_tr]:border-b", className)} {...props} />;
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
	return <tbody data-slot="table-body" className={cn("[&_tr:last-child]:border-0", className)} {...props} />;
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
	return <tr data-slot="table-row" className={cn("border-b", className)} {...props} />;
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
	return (
		<th
			data-slot="table-head"
			className={cn(
				"h-9 whitespace-nowrap px-2 text-left align-middle font-medium text-muted-foreground text-xs first:pl-0 last:pr-0",
				className,
			)}
			{...props}
		/>
	);
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
	return (
		<td
			data-slot="table-cell"
			className={cn("px-2 py-2.5 align-baseline first:pl-0 last:pr-0", className)}
			{...props}
		/>
	);
}

function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
	return (
		<caption data-slot="table-caption" className={cn("mt-3 text-muted-foreground", className)} {...props} />
	);
}

export { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow };
