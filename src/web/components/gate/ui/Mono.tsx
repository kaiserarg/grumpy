import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { showHidden } from "./untrusted";

/**
 * Something exact: a path, an id, a value. Characters that can't be seen are written out, and the
 * reading direction can't leak into the text around it. Wraps anywhere, so it always fits.
 */
export function Mono({
	children,
	className,
	...props
}: Omit<ComponentProps<"bdi">, "children"> & { children: string }) {
	return (
		<bdi
			className={cn("font-mono text-[0.92em] whitespace-pre-wrap wrap-anywhere", className)}
			{...props}
		>
			{showHidden(children)}
		</bdi>
	);
}
