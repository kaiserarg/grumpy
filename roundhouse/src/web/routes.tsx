import {
	BrainIcon,
	ChartNoAxesColumnIcon,
	CpuIcon,
	KanbanIcon,
	type LucideIcon,
	MessageSquareIcon,
	SettingsIcon,
} from "lucide-react";
import { type ComponentType, lazy } from "react";

/** The pages, in the order of the sidebar. Each is its own download, and has pages of its own under its path. */
export type Route = { path: string; name: string; icon: LucideIcon; page: ComponentType };

export const routes: Route[] = [
	{ path: "chat", name: "Chat", icon: MessageSquareIcon, page: lazy(() => import("./pages/Chat.tsx")) },
	{ path: "board", name: "Board", icon: KanbanIcon, page: lazy(() => import("./pages/Board.tsx")) },
	{ path: "memory", name: "Memory", icon: BrainIcon, page: lazy(() => import("./pages/Memory.tsx")) },
	{ path: "models", name: "Models", icon: CpuIcon, page: lazy(() => import("./pages/Models.tsx")) },
	{
		path: "usage",
		name: "Usage",
		icon: ChartNoAxesColumnIcon,
		page: lazy(() => import("./pages/Usage.tsx")),
	},
	{
		path: "settings",
		name: "Settings",
		icon: SettingsIcon,
		page: lazy(() => import("./pages/Settings.tsx")),
	},
];
