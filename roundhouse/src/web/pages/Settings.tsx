import { type ComponentType, lazy, Suspense, useEffect, useRef } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router";
import { Bar, Loading } from "../ui/index.tsx";

/** Each has its own file in pages/settings and its own address. */
const sections: { path: string; name: string; page: ComponentType }[] = [
	{ path: "general", name: "General", page: lazy(() => import("./settings/General.tsx")) },
	{ path: "agents", name: "Agents", page: lazy(() => import("./settings/Agents.tsx")) },
	{ path: "notices", name: "Notices", page: lazy(() => import("./settings/Notices.tsx")) },
	{ path: "routing", name: "Routing", page: lazy(() => import("./settings/Routing.tsx")) },
	{ path: "apps", name: "Other apps", page: lazy(() => import("./settings/Apps.tsx")) },
	{ path: "plans", name: "Plans", page: lazy(() => import("./settings/Plans.tsx")) },
	{ path: "data", name: "Data", page: lazy(() => import("./settings/Data.tsx")) },
];

export default function Settings() {
	const { pathname } = useLocation();
	const scroller = useRef<HTMLDivElement>(null);
	// Another section starts at its top. Braces, because newer browsers return a promise, which is no clean-up.
	useEffect(() => {
		if (pathname) scroller.current?.scrollTo(0, 0);
	}, [pathname]);
	return (
		<main className="flex h-full flex-col">
			<title>Settings · Roundhouse</title>
			<Bar title="Settings" />
			<div ref={scroller} className="@container relative min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto max-w-5xl @3xl:flex @3xl:gap-12 @3xl:px-8">
					<nav
						aria-label="Settings"
						className="sticky top-0 z-10 flex flex-wrap justify-between gap-x-2 border-b bg-background px-4 @md:justify-start @md:gap-x-5 @3xl:w-36 @3xl:shrink-0 @3xl:flex-col @3xl:flex-nowrap @3xl:gap-0.5 @3xl:self-start @3xl:border-0 @3xl:px-0 @3xl:pt-4.5"
					>
						{sections.map(({ path, name }) => (
							<NavLink
								key={path}
								to={`/settings/${path}`}
								className="-mb-px flex h-10 items-center whitespace-nowrap border-transparent border-b-2 text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=page]:border-foreground aria-[current=page]:text-foreground @md:text-sm @3xl:mb-0 @3xl:h-8 @3xl:rounded-lg @3xl:border-0 @3xl:px-2.5 @3xl:hover:bg-muted/60 @3xl:aria-[current=page]:bg-muted @3xl:aria-[current=page]:font-medium pointer-coarse:@3xl:h-10"
							>
								{name}
							</NavLink>
						))}
					</nav>
					<div className="min-w-0 max-w-3xl flex-1 px-4 pt-6 pb-16 @3xl:px-0">
						<Suspense fallback={<Loading>Opening…</Loading>}>
							<Routes>
								{sections.map(({ path, page: Section }) => (
									<Route key={path} path={path} element={<Section />} />
								))}
								<Route path="*" element={<Navigate to="/settings/general" replace />} />
							</Routes>
						</Suspense>
					</div>
				</div>
			</div>
		</main>
	);
}
