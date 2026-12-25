import {
	Bug,
	Building2,
	ChartNoAxesColumn,
	History,
	Mail,
	MessageSquare,
	Users,
} from "lucide-react";
import { Route } from "react-router";
import { page } from "./lib/page";
import { type SettingsItem, settingsRoutes } from "./settings";

const Overview = page(() => import("./pages/admin/Overview"), "Overview");
const People = page(() => import("./pages/admin/People"), "People");
const PersonPage = page(() => import("./pages/admin/People"), "PersonPage");
const Workspaces = page(() => import("./pages/admin/Workspaces"), "Workspaces");
const WorkspacePage = page(() => import("./pages/admin/Workspaces"), "WorkspacePage");
const Emails = page(() => import("./pages/admin/Emails"), "Emails");
const EmailPage = page(() => import("./pages/admin/Emails"), "EmailPage");
const Messages = page(() => import("./pages/admin/Messages"), "Messages");
const MessagePage = page(() => import("./pages/admin/Messages"), "MessagePage");
const Problems = page(() => import("./pages/admin/Problems"), "Problems");
const ProblemPage = page(() => import("./pages/admin/Problems"), "ProblemPage");
const Log = page(() => import("./pages/admin/Log"), "Log");

/** Pages under /admin, for the people who run the business. */
export const ADMIN_PAGES: SettingsItem[] = [
	{ path: "", label: "Overview", icon: ChartNoAxesColumn, element: <Overview /> },
	{ path: "people", label: "People", icon: Users, element: <People /> },
	{ path: "workspaces", label: "Workspaces", icon: Building2, element: <Workspaces /> },
	{ path: "emails", label: "Emails", icon: Mail, element: <Emails /> },
	{ path: "messages", label: "Messages", icon: MessageSquare, element: <Messages /> },
	{ path: "problems", label: "Problems", icon: Bug, element: <Problems /> },
	{ path: "log", label: "Admin log", icon: History, element: <Log /> },
];

/** Those, and the pages about one thing that they lead to. */
export const adminRoutes = [
	...settingsRoutes(ADMIN_PAGES),
	<Route key="person" path="people/:id" element={<PersonPage />} />,
	<Route key="workspace" path="workspaces/:id" element={<WorkspacePage />} />,
	<Route key="email" path="emails/:id" element={<EmailPage />} />,
	<Route key="message" path="messages/:id" element={<MessagePage />} />,
	<Route key="problem" path="problems/:id" element={<ProblemPage />} />,
];
