import type { ReactNode } from "react";
import { demo, limits, pricing, privacy, product, terms } from "./content";
import { page } from "./lib/page";
import { Landing, Start } from "./pages/Start";

const Pricing = page(() => import("./pages/Pricing"), "Pricing");
const Demo = page(() => import("./pages/Demo"), "Demo");
const Limits = page(() => import("./pages/Limits"), "Limits");
const Terms = page(() => import("./pages/Legal"), "Terms");
const Privacy = page(() => import("./pages/Legal"), "Privacy");
const Contact = page(() => import("./pages/Contact"), "Contact");

type PublicPage = {
	path: string;
	element: ReactNode;
	/** Downloads the page's own file, so that it is there before React takes over the ready-made HTML. */
	load: () => Promise<unknown>;
	/** For search results and link previews. */
	title?: string;
	description: string;
};

/** Pages for visitors. The build makes each into HTML. One line adds the route as well. */
export const PUBLIC_PAGES: PublicPage[] = [
	{ path: "/", element: <Start />, load: Landing.load, description: product.description },
	{ path: "/demo", element: <Demo />, load: Demo.load, ...demo },
	{ path: "/limits", element: <Limits />, load: Limits.load, ...limits },
	{ path: "/pricing", element: <Pricing />, load: Pricing.load, ...pricing },
	{ path: "/terms", element: <Terms />, load: Terms.load, ...terms },
	{ path: "/privacy", element: <Privacy />, load: Privacy.load, ...privacy },
	{
		path: "/contact",
		element: <Contact />,
		load: Contact.load,
		title: "Contact",
		description: "Ask a question, report a problem, or get help with signing in.",
	},
];
