import { Suspense } from "react";
import { NavLink, Outlet } from "react-router";
import { ModeFoot } from "./Mode.tsx";
import { routes } from "./routes.tsx";
import { Toasts } from "./ui/index.tsx";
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
								<NavLink to={`/${route.path}`}>{route.name}</NavLink>
							</li>
						))}
					</ul>
				</nav>
				<ModeFoot />
			</header>
			<Suspense fallback={<main className="page" aria-busy="true" />}>
				<Outlet />
			</Suspense>
			<Toasts />
		</div>
	);
}
