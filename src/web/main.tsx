import { ThemeProvider } from "next-themes";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";
import { PageBoundary } from "./components/ErrorBoundary";
import { NotFound } from "./components/Message";
import { MeProvider } from "./lib/me";
import { page } from "./lib/page";
import { Start } from "./pages/Start";
import "./styles.css";

// Each page is its own download. Import nothing else from a page here, or it lands in all of them.
const AppFrame = page(() => import("./components/AppFrame"), "AppFrame");
const Shell = page(() => import("./components/Shell"), "Shell");
const Home = page(() => import("./pages/Home"), "Home");
const Members = page(() => import("./pages/Members"), "Members");
const Settings = page(() => import("./pages/Settings"), "Settings");
const NewWorkspace = page(() => import("./pages/NewWorkspace"), "NewWorkspace");
const LogIn = page(() => import("./pages/SignIn"), "LogIn");
const SignUp = page(() => import("./pages/SignIn"), "SignUp");
const Join = page(() => import("./pages/SignIn"), "Join");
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
							{/* Pages that need to know who is signed in */}
							<Route element={<AppFrame />}>
								<Route path="/login" element={<LogIn />} />
								<Route path="/signup" element={<SignUp />} />
								<Route path="/join/:token" element={<Join />} />
								<Route path="/new" element={<NewWorkspace />} />
								<Route path="/w/:workspaceId" element={<Shell />}>
									<Route index element={<Home />} />
									<Route path="members" element={<Members />} />
									<Route path="settings" element={<Settings />} />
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
