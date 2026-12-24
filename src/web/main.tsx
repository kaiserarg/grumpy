import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Shell } from "./components/Shell";
import { MeProvider } from "./lib/me";
import { Home, Start } from "./pages/Home";
import { Members } from "./pages/Members";
import { Settings } from "./pages/Settings";
import { Join, LogIn, SignUp } from "./pages/SignIn";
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
						<Route path="/join/:token" element={<Join />} />
						<Route path="/w/:workspaceId" element={<Shell />}>
							<Route index element={<Home />} />
							<Route path="members" element={<Members />} />
							<Route path="settings" element={<Settings />} />
						</Route>
						<Route path="*" element={<Navigate to="/" replace />} />
					</Routes>
				</MeProvider>
			</BrowserRouter>
			<Toaster />
		</TooltipProvider>
	</StrictMode>,
);
