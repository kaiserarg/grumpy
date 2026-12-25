import { type ComponentType, lazy, Suspense } from "react";
import { Navigate, NavLink, Route, Routes } from "react-router";
import { Loading, Page } from "../ui/index.tsx";
import "./Settings.css";

/** Each has its own file in pages/settings and its own address. */
const sections: { path: string; name: string; page: ComponentType }[] = [
	{ path: "general", name: "General", page: lazy(() => import("./settings/General.tsx")) },
	{ path: "agents", name: "Agents", page: lazy(() => import("./settings/Agents.tsx")) },
	{ path: "notices", name: "Notices", page: lazy(() => import("./settings/Notices.tsx")) },
	{ path: "routing", name: "Routing", page: lazy(() => import("./settings/Routing.tsx")) },
	{ path: "apps", name: "Other apps", page: lazy(() => import("./settings/Apps.tsx")) },
	{ path: "plans", name: "Plans", page: lazy(() => import("./settings/Plans.tsx")) },
	{ path: "data", name: "Data", page: lazy(() => import("./settings/Data.tsx")) },
];

export default function Settings() {
	return (
		<Page title="Settings">
			<nav className="settings-nav" aria-label="Settings">
				{sections.map(({ path, name }) => (
					<NavLink key={path} to={`/settings/${path}`}>
						{name}
					</NavLink>
				))}
			</nav>
			<Suspense fallback={<Loading>Opening…</Loading>}>
				<Routes>
					{sections.map(({ path, page: Section }) => (
						<Route key={path} path={path} element={<Section />} />
					))}
					<Route path="*" element={<Navigate to="/settings/general" replace />} />
				</Routes>
			</Suspense>
		</Page>
	);
}
