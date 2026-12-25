import { type ComponentProps, useEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router";
import { cn } from "@/lib/utils";

const isTyping = () => document.activeElement?.matches("input, textarea, select");
/** An open menu or dialog hands focus back to its button as it goes, so wait for that. */
const isCovered = () =>
	document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]');

/**
 * The heading of a page. Opening a page moves focus here and scrolls to the top, as a browser does by
 * itself for a full page load, so a screen reader says where the person is and Tab continues from here.
 */
export function Heading({
	as: Tag = "h1",
	className,
	...props
}: ComponentProps<"h1"> & { as?: "h1" | "h2" }) {
	const ref = useRef<HTMLHeadingElement>(null);
	const { pathname, key } = useLocation();
	const action = useNavigationType();
	const isFirst = key === "default";
	useEffect(() => {
		if (isFirst) return;
		if (action !== "POP") window.scrollTo(0, 0);
		let timer: ReturnType<typeof setTimeout>;
		const arrive = (tries: number) => {
			if (isCovered() && tries) timer = setTimeout(arrive, 50, tries - 1);
			// The heading of a page within this one says more, whichever of the two arrives last.
			else if (!isTyping() && !document.activeElement?.matches("h2[data-heading]")) {
				ref.current?.focus({ preventScroll: true });
			}
		};
		arrive(20);
		return () => clearTimeout(timer);
	}, [pathname]);
	return (
		<Tag
			ref={ref}
			tabIndex={-1}
			data-heading
			className={cn("outline-none", className)}
			{...props}
		/>
	);
}
