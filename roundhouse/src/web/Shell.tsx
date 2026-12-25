import { Suspense, useEffect } from "react";
import { NavLink, Outlet, useRouteError } from "react-router";
import { api, read, useHub, useLive } from "./lib/data.ts";
import { ModeFoot } from "./Mode.tsx";
import { routes } from "./routes.tsx";
import { Button, Empty, Loading, Page, Problem, Toasts } from "./ui/index.tsx";
import "./shell.css";

export function Shell() {
	const hub = useHub();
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
				{hub === "signed out" ? <SignIn /> : <Outlet />}
			</Suspense>
			{hub === "lost" && (
				<p className="shell-lost" role="status">
					The hub isn't answering. If it stopped, start it again with <code>pnpm start</code>. This page goes
					on by itself.
				</p>
			)}
			<Toasts />
		</div>
	);
}

const reload = () => window.location.reload();

/**
 * Instead of a page that broke, with the way to the others still there. Most often its code couldn't be fetched: the
 * hub has stopped, or was started again in a newer version, which has other files.
 */
export function Broken() {
	const error = useRouteError();
	const code = error instanceof Error && /preload|dynamically imported|module script/i.test(error.message);
	useEffect(() => {
		if (!code) return;
		// Once by itself. If that doesn't help, more of it won't either.
		const last = Number(sessionStorage.getItem("reloaded") ?? 0);
		if (Date.now() - last < 30_000) return;
		const look = async () => {
			if (!(await fetch("/").catch(() => null))?.ok) return;
			sessionStorage.setItem("reloaded", String(Date.now()));
			reload();
		};
		void look();
		const timer = setInterval(() => void look(), 3000);
		return () => clearInterval(timer);
	}, [code]);
	return (
		<Page title={code ? "This page isn't here yet" : "This page broke"}>
			{code ? (
				<Empty action={<Button onPress={reload}>Load it again</Button>}>
					The hub didn't send it. If it stopped, start it again with <code>pnpm start</code>. This page loads
					as soon as the hub answers.
				</Empty>
			) : (
				<Problem error={error} retry={reload} />
			)}
		</Page>
	);
}

function SignIn() {
	return (
		<Page title="This browser isn't signed in">
			<Empty>
				Each link that the hub prints when it starts signs one browser in, once. For a new link, run{" "}
				<code>pnpm start</code> again in a second terminal. The hub that is running stays as it is. This page
				notices by itself.
			</Empty>
		</Page>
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
