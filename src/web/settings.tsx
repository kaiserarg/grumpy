import { CreditCard, Settings as General, History, Shield, UserRound, Users } from "lucide-react";
import type { SettingsItem } from "@/components/SettingsLayout";
import { Profile, Security } from "./pages/Account";
import { Activity } from "./pages/Activity";
import { Billing } from "./pages/Billing";
import { Members } from "./pages/Members";
import { Settings } from "./pages/Settings";

/** Pages under /w/:workspaceId/settings. One line adds both the page and its place in the menu. */
export const WORKSPACE_SETTINGS: SettingsItem[] = [
	{ path: "", label: "General", icon: General, element: <Settings /> },
	{ path: "members", label: "Members", icon: Users, element: <Members /> },
	{ path: "billing", label: "Billing", icon: CreditCard, element: <Billing /> },
	{ path: "activity", label: "Activity", icon: History, element: <Activity />, admin: true },
];

/** Pages under /account, which are about the person and not a workspace. */
export const ACCOUNT_SETTINGS: SettingsItem[] = [
	{ path: "", label: "Profile", icon: UserRound, element: <Profile /> },
	{ path: "security", label: "Security", icon: Shield, element: <Security /> },
];
