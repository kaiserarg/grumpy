import { ThemeProvider } from "next-themes";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";
import { ADMIN_PAGES, adminRoutes } from "./admin";
import { PageBoundary } from "./components/ErrorBoundary";
import { Deleted, NotFound } from "./components/Message";
import { MeProvider } from "./lib/me";
import { page } from "./lib/page";
import { Start } from "./pages/Start";
import { ACCOUNT_SETTINGS, settingsRoutes, WORKSPACE_SETTINGS } from "./settings";
import "./styles.css";

// Each page is its own download. Import nothing else from a page here, or it lands in all of them.
const AppFrame = page(() => import("./components/AppFrame"), "AppFrame");
const Shell = page(() => import("./components/Shell"), "Shell");
const AdminShell = page(() => import("./components/AdminShell"), "AdminShell");
const Pricing = page(() => import("./pages/Pricing"), "Pricing");
const Terms = page(() => import("./pages/Legal"), "Terms");
const Privacy = page(() => import("./pages/Legal"), "Privacy");
const Contact = page(() => import("./pages/Contact"), "Contact");
const Home = page(() => import("./pages/Home"), "Home");
const SettingsLayout = page(() => import("./components/SettingsLayout"), "SettingsLayout");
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

createRoot(document.getElementById("root") as HTMLElement).render(
	<StrictMode>
		<ThemeProvider
			attribute="class"
			disableTransitionOnChange
			// public/theme.js already did this script's work, so keep the browser from running it.
			scriptProps={{ type: "application/json" }}
		>
			<BrowserRouter>
				<MeProvider>
					<PageBoundary>
						<Routes>
							{/* Public pages */}
							<Route path="/" element={<Start />} />
							<Route path="/pricing" element={<Pricing />} />
							<Route path="/terms" element={<Terms />} />
							<Route path="/privacy" element={<Privacy />} />
							<Route path="/contact" element={<Contact />} />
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
			</BrowserRouter>
			<Suspense>
				<Toaster />
			</Suspense>
		</ThemeProvider>
	</StrictMode>,
);
