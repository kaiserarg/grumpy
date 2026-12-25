import { type ComponentType, lazy } from "react";

/** The stations on the line, in order. Each page is its own download. */
export type Route = { path: string; name: string; page: ComponentType; nested?: boolean };

export const routes: Route[] = [
	{ path: "chat", name: "Chat", nested: true, page: lazy(() => import("./pages/Chat.tsx")) },
	{ path: "board", name: "Board", nested: true, page: lazy(() => import("./pages/Board.tsx")) },
	{ path: "memory", name: "Memory", nested: true, page: lazy(() => import("./pages/Memory.tsx")) },
	{ path: "models", name: "Models", nested: true, page: lazy(() => import("./pages/Models.tsx")) },
	{ path: "usage", name: "Usage", nested: true, page: lazy(() => import("./pages/Usage.tsx")) },
	{ path: "settings", name: "Settings", nested: true, page: lazy(() => import("./pages/Settings.tsx")) },
];
