import "./lib/strict.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { lazy, StrictMode } from "react";
import { RouterProvider as AriaRouter } from "react-aria-components";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, Outlet, useHref, useNavigate } from "react-router";
import { RouterProvider } from "react-router/dom";
import "./base.css";
import { listen, queries } from "./lib/data.ts";
import { routes } from "./routes.tsx";
import { Shell } from "./Shell.tsx";

/** Lets links inside React Aria components use the app's router. */
function Links() {
	const navigate = useNavigate();
	return (
		<AriaRouter navigate={navigate} useHref={useHref}>
			<Outlet />
		</AriaRouter>
	);
}

const Task = lazy(() => import("./pages/Task.tsx"));

const router = createBrowserRouter([
	{
		element: <Links />,
		children: [
			{
				element: <Shell />,
				children: [
					{ index: true, element: <Navigate to="/chat" replace /> },
					...routes.map((route) => ({
						path: route.nested ? `${route.path}/*` : route.path,
						element: <route.page />,
					})),
					{ path: "board/:project/:number", element: <Task /> },
					{ path: "*", element: <Navigate to="/chat" replace /> },
				],
			},
		],
	},
]);

listen();
createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<QueryClientProvider client={queries}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	</StrictMode>,
);
