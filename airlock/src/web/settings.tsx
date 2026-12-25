import {
	Bot,
	CreditCard,
	Settings as General,
	History,
	type LucideIcon,
	Shield,
	Smartphone,
	UserRound,
	Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { Route } from "react-router";
import { page } from "./lib/page";

// Each page is its own download, like the ones in main.tsx.
const Settings = page(() => import("./pages/Settings"), "Settings");
const Activity = page(() => import("./pages/Activity"), "Activity");
const Billing = page(() => import("./pages/Billing"), "Billing");
const Members = page(() => import("./pages/Members"), "Members");
const Agents = page(() => import("./pages/gate/Agents"), "Agents");
const Devices = page(() => import("./pages/gate/Devices"), "Devices");
const Profile = page(() => import("./pages/Account"), "Profile");
const Security = page(() => import("./pages/Account"), "Security");

/** A page in a settings layout. `path` is "" for the first one. `admin` hides it from plain members. */
export type SettingsItem = {
	path: string;
	label: string;
	icon: LucideIcon;
	element: ReactNode;
	admin?: boolean;
};

/** Pages under /w/:workspaceId/settings. One line adds both the page and its place in the menu. */
export const WORKSPACE_SETTINGS: SettingsItem[] = [
	{ path: "", label: "General", icon: General, element: <Settings /> },
	{ path: "members", label: "Members", icon: Users, element: <Members /> },
	{ path: "agents", label: "Agents", icon: Bot, element: <Agents /> },
	{ path: "devices", label: "Approval devices", icon: Smartphone, element: <Devices /> },
	{ path: "billing", label: "Billing", icon: CreditCard, element: <Billing /> },
	{ path: "activity", label: "Activity", icon: History, element: <Activity />, admin: true },
];

/** Pages under /account, which are about the person and not a workspace. */
export const ACCOUNT_SETTINGS: SettingsItem[] = [
	{ path: "", label: "Profile", icon: UserRound, element: <Profile /> },
	{ path: "security", label: "Security", icon: Shield, element: <Security /> },
];

/** The routes for a list of settings pages. Use inside the layout's route. */
export const settingsRoutes = (items: SettingsItem[]) =>
	items.map(({ path, element }) =>
		path ? (
			<Route key={path} path={path} element={element} />
		) : (
			<Route key="index" index element={element} />
		),
	);
