import { createRoot, hydrateRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { isPrebuilt, root } from "./lib/prebuilt";
import { watchForProblems } from "./lib/problems";
import { PUBLIC_PAGES } from "./public";
import "./styles.css";

watchForProblems();

const app = (
	<BrowserRouter>
		<App />
	</BrowserRouter>
);

// Public pages arrive as HTML from the build, and React takes them over. Without the page's own file
// at hand, it would first clear the screen.
const takeOver = () => hydrateRoot(root as HTMLElement, app);
const here = isPrebuilt && PUBLIC_PAGES.find(({ path }) => path === location.pathname);
if (here) here.load().then(takeOver, takeOver);
else createRoot(root as HTMLElement).render(app);
