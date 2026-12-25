import { Suspense } from "react";
import { NavLink, Outlet } from "react-router";
import { api, read, useLive } from "./lib/data.ts";
import { ModeFoot } from "./Mode.tsx";
import { routes } from "./routes.tsx";
import { Loading, Toasts } from "./ui/index.tsx";
import "./shell.css";

export function Shell() {
	return (
		<div className="shell">
			<header className="rail">
				<NavLink to="/" className="name">
					Roundhouse
				</NavLink>
				<nav aria-label="Pages">
					<ul>
						{routes.map((route) => (
							<li key={route.path}>
								<NavLink to={`/${route.path}`}>
									{route.name}
									{route.path === "board" && <NeedsYou />}
								</NavLink>
							</li>
						))}
					</ul>
				</nav>
				<ModeFoot />
			</header>
			<Suspense
				fallback={
					<main className="page">
						<Loading>Opening…</Loading>
					</main>
				}
			>
				<Outlet />
			</Suspense>
			<Toasts />
		</div>
	);
}

/** Tasks that wait for a person, on every page. */
function NeedsYou() {
	const { data } = useLive(["board"], ["projects", "tasks", "landings", "approvals"], () =>
		read(api.board.$get()),
	);
	if (!data?.needsYou) return null;
	return (
		<span className="count">
			{data.needsYou}
			<span className="sr"> waiting for you</span>
		</span>
	);
}
