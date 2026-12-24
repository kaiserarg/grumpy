import { type ComponentType, lazy, useEffect } from "react";
import { product } from "@/content";

/** The page's own file couldn't be fetched: usually a newer version has replaced it. */
export class PageLoadError extends Error {}

// biome-ignore lint/suspicious/noExplicitAny: a page may take any props, and keeps their types.
type AnyComponent = ComponentType<any>;

/** A page that is downloaded when it is first opened: `page(() => import("./pages/Home"), "Home")`. */
export function page<Name extends string, File extends Record<Name, AnyComponent>>(
	load: () => Promise<File>,
	name: Name,
) {
	return lazy<File[Name]>(() =>
		load().then(
			(file) => ({ default: file[name] }),
			(cause) => {
				throw new PageLoadError("Could not load the page", { cause });
			},
		),
	);
}

/** Names the browser tab. */
export function useTitle(title?: string) {
	useEffect(() => {
		document.title = title ? `${title} · ${product.name}` : product.name;
	}, [title]);
}
