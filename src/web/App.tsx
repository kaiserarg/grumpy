import { ThemeProvider } from "next-themes";
import { lazy, StrictMode, Suspense } from "react";
import { Route, Routes } from "react-router";
import { ADMIN_PAGES, adminRoutes } from "./admin";
import { PageBoundary } from "./components/ErrorBoundary";
import { Deleted, NotFound } from "./components/Message";
import { MeProvider } from "./lib/me";
import { page } from "./lib/page";
import { PUBLIC_PAGES } from "./public";
import { ACCOUNT_SETTINGS, settingsRoutes, WORKSPACE_SETTINGS } from "./settings";

// Each page is its own download. Import nothing else from a page here, or it lands in all of them.
const AppFrame = page(() => import("./components/AppFrame"), "AppFrame");
const Shell = page(() => import("./components/Shell"), "Shell");
const Home = page(() => import("./pages/Home"), "Home");
const Approvals = page(() => import("./pages/gate/Approvals"), "Approvals");
const Approval = page(() => import("./pages/gate/Approval"), "Approval");
const OperationHistory = page(() => import("./pages/gate/History"), "History");
const Servers = page(() => import("./pages/gate/Servers"), "Servers");
const Server = page(() => import("./pages/gate/Server"), "Server");
const Rules = page(() => import("./pages/gate/Rules"), "Rules");
const Report = page(() => import("./pages/gate/Report"), "Report");
const SettingsLayout = page(() => import("./components/SettingsLayout"), "SettingsLayout");
const AdminShell = page(() => import("./components/AdminShell"), "AdminShell");
const NewWorkspace = page(() => import("./pages/NewWorkspace"), "NewWorkspace");
const ToBilling = page(() => import("./pages/ToBilling"), "ToBilling");
const LogIn = page(() => import("./pages/SignIn"), "LogIn");
const SignUp = page(() => import("./pages/SignIn"), "SignUp");
const Join = page(() => import("./pages/SignIn"), "Join");
const Forgot = page(() => import("./pages/Recovery"), "Forgot");
const Reset = page(() => import("./pages/Recovery"), "Reset");
const Confirm = page(() => import("./pages/Recovery"), "Confirm");
const Toaster = lazy(() =>
	import("./components/ui/sonner").then((file) => ({ default: file.Toaster })),
);

/** The whole app. It needs a router around it: the browser's, or the build's for the public pages. */
export function App() {
	return (
		<StrictMode>
			<ThemeProvider
				attribute="class"
				disableTransitionOnChange
				// public/theme.js already did this script's work, so keep the browser from running it.
				scriptProps={{ type: "application/json" }}
			>
				<MeProvider>
					<PageBoundary>
						<Routes>
							{/* Public pages */}
							{PUBLIC_PAGES.map(({ path, element }) => (
								<Route key={path} path={path} element={element} />
							))}
							<Route path="/deleted" element={<Deleted />} />
							{/* Pages that need to know who is signed in */}
							<Route element={<AppFrame />}>
								<Route path="/login" element={<LogIn />} />
								<Route path="/signup" element={<SignUp />} />
								<Route path="/forgot" element={<Forgot />} />
								<Route path="/reset/:token" element={<Reset />} />
								<Route path="/confirm/:token" element={<Confirm />} />
								<Route path="/join/:token" element={<Join />} />
								<Route path="/billing" element={<ToBilling />} />
								<Route path="/new" element={<NewWorkspace />} />
								<Route path="/w/:workspaceId" element={<Shell />}>
									<Route index element={<Home />} />
									<Route path="approvals" element={<Approvals />} />
									<Route path="approvals/:operationId" element={<Approval />} />
									<Route path="history" element={<OperationHistory />} />
									<Route path="servers" element={<Servers />} />
									<Route path="servers/:serverId" element={<Server />} />
									<Route path="rules" element={<Rules />} />
									<Route path="report" element={<Report />} />
									<Route
										path="settings"
										element={<SettingsLayout title="Settings" items={WORKSPACE_SETTINGS} />}
									>
										{settingsRoutes(WORKSPACE_SETTINGS)}
									</Route>
								</Route>
								<Route path="/admin" element={<AdminShell />}>
									<Route element={<SettingsLayout title="Business admin" items={ADMIN_PAGES} />}>
										{adminRoutes}
									</Route>
								</Route>
								<Route path="/account" element={<Shell />}>
									<Route element={<SettingsLayout title="Account" items={ACCOUNT_SETTINGS} />}>
										{settingsRoutes(ACCOUNT_SETTINGS)}
									</Route>
								</Route>
							</Route>
							<Route path="*" element={<NotFound />} />
						</Routes>
					</PageBoundary>
				</MeProvider>
				<Suspense>
					<Toaster />
				</Suspense>
			</ThemeProvider>
		</StrictMode>
	);
}
