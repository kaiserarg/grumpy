import { type ReactNode, useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation, useParams, useResolvedPath } from "react-router";
import { Loading, Page } from "@/components/app";
import { Heading } from "@/components/Heading";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";
import type { SettingsItem } from "../settings";
import { PageBoundary } from "./ErrorBoundary";

/** Pages with a side menu, which is a row of tabs on a phone. */
export function SettingsLayout({ title, items }: { title: string; items: SettingsItem[] }) {
	const base = useResolvedPath("").pathname;
	const { pathname } = useLocation();
	const open = items.find(({ path }) => pathname === (path ? `${base}/${path}` : base));
	const { workspaceId } = useParams();
	const role = useMe().me?.workspaces.find((w) => w.id === workspaceId)?.role;
	const shown = items.filter((item) => !item.admin || role !== "member");
	const menu = useRef<HTMLElement>(null);
	// On a phone the menu may be wider than the screen.
	useEffect(() => {
		const tab = menu.current?.querySelector("[aria-current=page]");
		tab?.scrollIntoView({ inline: "center", block: "nearest" });
	}, [pathname]);
	return (
		<Page title={title} tabTitle={open && `${open.label} · ${title}`}>
			<div className="flex flex-col gap-6 lg:flex-row lg:gap-8">
				<nav
					ref={menu}
					aria-label={title}
					className="-mx-4 flex shrink-0 gap-1 overflow-x-auto border-b px-4 pb-2 lg:mx-0 lg:w-44 lg:flex-col lg:overflow-visible lg:border-0 lg:p-0"
				>
					{shown.map(({ path, label, icon: Icon }) => (
						<NavLink
							key={path}
							to={path ? `${base}/${path}` : base}
							end={!path}
							className={({ isActive }) =>
								cn(
									"flex min-h-9 shrink-0 items-center gap-2 rounded-md px-3 text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
									isActive ? "bg-muted font-medium" : "text-muted-foreground",
								)
							}
						>
							<Icon className="size-4 max-lg:hidden" aria-hidden />
							{label}
						</NavLink>
					))}
				</nav>
				<div className="min-w-0 flex-1">
					<PageBoundary fallback={<Loading />}>
						<Outlet />
					</PageBoundary>
				</div>
			</div>
		</Page>
	);
}

/** One page inside a settings layout: its title, buttons on the right, and the content. */
export function SettingsPage({
	title,
	description,
	actions,
	children,
}: {
	title: string;
	description?: ReactNode;
	actions?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section aria-label={title} className="@container space-y-6">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 space-y-1">
					<Heading as="h2" className="text-lg font-semibold">
						{title}
					</Heading>
					{description && <p className="text-sm text-muted-foreground">{description}</p>}
				</div>
				{actions}
			</div>
			{children}
		</section>
	);
}

/** One subject on a settings page. A thin line sets it apart from the one above. */
export function SettingsSection({
	title,
	description,
	action,
	children,
}: {
	title: ReactNode;
	description?: ReactNode;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="grid gap-x-10 gap-y-5 border-t pt-6 pb-4 @2xl:grid-cols-[14rem_1fr]">
			<div className="space-y-1.5">
				<h3 className="text-sm font-medium">{title}</h3>
				{description && (
					<div className="text-sm text-pretty wrap-anywhere text-muted-foreground">
						{description}
					</div>
				)}
				{action && <div className="pt-2">{action}</div>}
			</div>
			<div className="min-w-0 space-y-4 text-sm">{children}</div>
		</section>
	);
}
