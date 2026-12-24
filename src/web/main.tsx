import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SettingsLayout, settingsRoutes } from "./components/SettingsLayout";
import { Shell } from "./components/Shell";
import { MeProvider } from "./lib/me";
import { Home, Start } from "./pages/Home";
import { Confirm, Forgot, Reset } from "./pages/Recovery";
import { Join, LogIn, SignUp } from "./pages/SignIn";
import { ACCOUNT_SETTINGS, WORKSPACE_SETTINGS } from "./settings";
import "./styles.css";

createRoot(document.getElementById("root") as HTMLElement).render(
	<StrictMode>
		<TooltipProvider>
			<BrowserRouter>
				<MeProvider>
					<Routes>
						<Route path="/" element={<Start />} />
						<Route path="/login" element={<LogIn />} />
						<Route path="/signup" element={<SignUp />} />
						<Route path="/forgot" element={<Forgot />} />
						<Route path="/reset/:token" element={<Reset />} />
						<Route path="/confirm/:token" element={<Confirm />} />
						<Route path="/join/:token" element={<Join />} />
						<Route path="/w/:workspaceId" element={<Shell />}>
							<Route index element={<Home />} />
							<Route
								path="settings"
								element={<SettingsLayout title="Settings" items={WORKSPACE_SETTINGS} />}
							>
								{settingsRoutes(WORKSPACE_SETTINGS)}
							</Route>
						</Route>
						<Route path="/account" element={<Shell />}>
							<Route element={<SettingsLayout title="Account" items={ACCOUNT_SETTINGS} />}>
								{settingsRoutes(ACCOUNT_SETTINGS)}
							</Route>
						</Route>
						<Route path="*" element={<Navigate to="/" replace />} />
					</Routes>
				</MeProvider>
			</BrowserRouter>
			<Toaster />
		</TooltipProvider>
	</StrictMode>,
);
