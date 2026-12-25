import { Suspense, useEffect } from "react";
import { Outlet, useRouteError } from "react-router";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { useHub } from "./lib/data.ts";
import { useWarnings } from "./Mode.tsx";
import { AppSidebar } from "./Sidebar.tsx";
import { Button, Empty, Loading, Page, Problem } from "./ui/index.tsx";

export function Shell() {
	const hub = useHub();
	useWarnings();
	return (
		<SidebarProvider className="h-full min-h-0">
			<AppSidebar signedIn={hub !== "signed out"} />
			<div className="h-full min-w-0 flex-1">
				<Suspense
					fallback={
						<main className="p-6">
							<Loading>Opening…</Loading>
						</main>
					}
				>
					{hub === "signed out" ? <SignIn /> : <Outlet />}
				</Suspense>
			</div>
			{hub === "lost" && (
				<p
					className="fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-50 max-w-[min(26rem,calc(100vw-2rem))] rounded-lg bg-foreground px-4 py-3 text-background shadow-lg"
					role="status"
				>
					The hub isn't answering. If it stopped, start it again with <code>pnpm start</code>. This page goes
					on by itself.
				</p>
			)}
			<Toaster />
		</SidebarProvider>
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
