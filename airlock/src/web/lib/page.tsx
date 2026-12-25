import { type ComponentProps, type ComponentType, lazy, useEffect, useState } from "react";
import { product } from "@/content";

/** The page's own file couldn't be fetched: usually a newer version has replaced it. */
export class PageLoadError extends Error {}

// biome-ignore lint/suspicious/noExplicitAny: a page may take any props, and keeps their types.
type AnyComponent = ComponentType<any>;

/** A page that is downloaded when it is first opened: `page(() => import("./pages/Home"), "Home")`. */
export function page<Name extends string, File extends Record<Name, AnyComponent>>(
	download: () => Promise<File>,
	name: Name,
) {
	let loaded: AnyComponent | undefined;
	const load = () =>
		download().then(
			(file) => {
				loaded = file[name];
				return { default: file[name] };
			},
			(cause) => {
				throw new PageLoadError("Could not load the page", { cause });
			},
		);
	const Lazy = lazy(load);
	function Page(props: ComponentProps<File[Name]>) {
		// `lazy` leaves the screen empty for a moment even when the file is here, so go without it then.
		const [Ready] = useState<AnyComponent>(() => loaded ?? Lazy);
		return <Ready {...props} />;
	}
	return Object.assign(Page, { load });
}

const tab = { title: product.name as string, waiting: 0 };
function showTab() {
	document.title = tab.waiting ? `(${tab.waiting}) ${tab.title}` : tab.title;
}

/** Names the browser tab. */
export function useTitle(title?: string) {
	useEffect(() => {
		tab.title = title ? `${title} · ${product.name}` : product.name;
		showTab();
	}, [title]);
}

/** Puts how much waits for a person in front of the tab's name, to be seen from another tab. */
export function useTabCount(waiting: number) {
	useEffect(() => {
		tab.waiting = waiting;
		showTab();
		return () => {
			tab.waiting = 0;
			showTab();
		};
	}, [waiting]);
}
