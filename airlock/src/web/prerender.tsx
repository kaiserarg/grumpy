import { prerender } from "react-dom/static";
import { StaticRouter } from "react-router";
import { App } from "./App";
import { product } from "./content";
import { PUBLIC_PAGES } from "./public";

export { PUBLIC_PAGES, product };

/** A public page as HTML. Only the build uses this: see prerender.ts. */
export async function render(path: string) {
	const { prelude } = await prerender(
		<StaticRouter location={path}>
			<App />
		</StaticRouter>,
		// Larger parts would otherwise come as a script that moves them into place.
		{ progressiveChunkSize: Number.POSITIVE_INFINITY },
	);
	return new Response(prelude).text();
}
