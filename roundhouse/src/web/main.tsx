import "./lib/strict.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { lazy, StrictMode } from "react";
import { RouterProvider as AriaRouter } from "react-aria-components";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, Outlet, useHref, useNavigate } from "react-router";
import { RouterProvider } from "react-router/dom";
import "./base.css";
import { api, listen, queries, read, useLive } from "./lib/data.ts";
import { routes } from "./routes.tsx";
import { Broken, Shell } from "./Shell.tsx";
import { Loading } from "./ui/index.tsx";

/** Lets links inside React Aria components use the app's router. */
function Links() {
	const navigate = useNavigate();
	return (
		<AriaRouter navigate={navigate} useHref={useHref}>
			<Outlet />
		</AriaRouter>
	);
}

const Welcome = lazy(() => import("./pages/Welcome.tsx"));

/** The first time, to the page that finds what is here. After that, to Chat. */
function Start() {
	const { data, isError } = useLive(["settings"], ["settings"], () => read(api.settings.$get()));
	if (!data && !isError)
		return (
			<main className="page">
				<Loading />
			</main>
		);
	return <Navigate to={data && !data.welcomed ? "/welcome" : "/chat"} replace />;
}
const Task = lazy(() => import("./pages/Task.tsx"));

const router = createBrowserRouter([
	{
		element: <Links />,
		children: [
			{
				element: <Shell />,
				children: [
					{
						// Of its own, so that the rail stays when a page breaks.
						errorElement: <Broken />,
						children: [
							{ index: true, element: <Start /> },
							{ path: "welcome", element: <Welcome /> },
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
		],
	},
]);

void listen();
createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<QueryClientProvider client={queries}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	</StrictMode>,
);
