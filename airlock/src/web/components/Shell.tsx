import {
	ChartNoAxesColumn,
	CircleQuestionMark,
	History,
	House,
	ListChecks,
	LogOut,
	Server,
	Settings,
	Stamp,
	SunMoon,
	UserRound,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect } from "react";
import { Link, Outlet, useLocation, useParams } from "react-router";
import { ConfirmEmailNote } from "@/components/ConfirmEmailNote";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarHeader,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	useSidebar,
} from "@/components/ui/sidebar";
import { signOut } from "@/lib/api";
import { useMe } from "@/lib/me";
import { lastWorkspace, rememberWorkspace } from "@/lib/workspace";
import { Loading } from "./app";
import { PageBoundary } from "./ErrorBoundary";
import { WaitingCount, WaitingInTab } from "./gate/WaitingCount";
import { NoAccess } from "./NoAccess";
import { SignInFirst } from "./SignInFirst";
import { SkipLink } from "./SkipLink";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

/** Add a page to the menu here, and its route in main.tsx. */
const MENU = [
	{ to: "", label: "Home", icon: House },
	{ to: "/approvals", label: "Approvals", icon: Stamp },
	{ to: "/history", label: "History", icon: History },
	{ to: "/servers", label: "Servers", icon: Server },
	{ to: "/rules", label: "Rules", icon: ListChecks },
	{ to: "/settings", label: "Settings", icon: Settings },
];

function ThemeMenu() {
	const { theme, setTheme } = useTheme();
	return (
		<SidebarMenuItem>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<SidebarMenuButton>
						<SunMoon />
						<span>Theme</span>
					</SidebarMenuButton>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" side="top" className="w-40">
					<DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
						<DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
						<DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
						<DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		</SidebarMenuItem>
	);
}

const isWithin = (pathname: string, page: string) =>
	pathname === page || pathname.startsWith(`${page}/`);

/** The frame around every signed-in page: workspace switcher, menu, account and sign out. */
export function Shell() {
	const { workspaceId } = useParams();
	const { pathname } = useLocation();
	const { me } = useMe();
	const isMember = me?.workspaces.some((w) => w.id === workspaceId);
	useEffect(() => {
		if (workspaceId && isMember) rememberWorkspace(workspaceId);
	}, [workspaceId, isMember]);
	if (!me) return <SignInFirst />;
	// Pages outside a workspace, such as /account, keep showing the one the person came from.
	const workspace = workspaceId
		? me.workspaces.find((w) => w.id === workspaceId)
		: lastWorkspace(me);
	if (workspaceId && !workspace) return <NoAccess email={me.user.email} />;
	return (
		<SidebarProvider>
			<SkipLink />
			<CloseOnArrival pathname={pathname} />
			{workspaceId && <WaitingInTab />}
			<Sidebar role="navigation" aria-label="Main">
				<SidebarHeader>
					<WorkspaceSwitcher current={workspace} />
				</SidebarHeader>
				<SidebarContent>
					<SidebarGroup>
						<SidebarMenu>
							{workspace &&
								MENU.map(({ to, label, icon: Icon }) => (
									<SidebarMenuItem key={to}>
										<SidebarMenuButton
											asChild
											isActive={
												to
													? isWithin(pathname, `/w/${workspace.id}${to}`)
													: pathname === `/w/${workspace.id}`
											}
										>
											<Link to={`/w/${workspace.id}${to}`}>
												<Icon />
												<span>{label}</span>
											</Link>
										</SidebarMenuButton>
										{to === "/approvals" && workspaceId && <WaitingCount />}
									</SidebarMenuItem>
								))}
						</SidebarMenu>
					</SidebarGroup>
				</SidebarContent>
				<SidebarFooter>
					<SidebarMenu>
						{me.admin && (
							<SidebarMenuItem>
								<SidebarMenuButton asChild isActive={isWithin(pathname, "/admin")}>
									<Link to="/admin">
										<ChartNoAxesColumn />
										<span>Business admin</span>
									</Link>
								</SidebarMenuButton>
							</SidebarMenuItem>
						)}
						<SidebarMenuItem>
							<SidebarMenuButton asChild size="lg" isActive={isWithin(pathname, "/account")}>
								<Link to="/account">
									<span className="sr-only">Account:</span> <UserRound />
									<span className="grid">
										<span className="truncate font-medium">{me.user.name}</span>
										<span className="truncate text-xs text-muted-foreground">{me.user.email}</span>
									</span>
								</Link>
							</SidebarMenuButton>
						</SidebarMenuItem>
						<SidebarMenuItem>
							<SidebarMenuButton asChild>
								<Link to="/contact">
									<CircleQuestionMark />
									<span>Help</span>
								</Link>
							</SidebarMenuButton>
						</SidebarMenuItem>
						<ThemeMenu />
						<SidebarMenuItem>
							<SidebarMenuButton onClick={() => signOut()}>
								<LogOut />
								<span>Sign out</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarFooter>
			</Sidebar>
			<SidebarInset id="content" tabIndex={-1} className="min-w-0 outline-none">
				<div className="contents print:hidden">
					<ConfirmEmailNote />
				</div>
				<PageBoundary
					fallback={
						<div className="px-4 md:px-6">
							<Loading />
						</div>
					}
				>
					{/* A new role loads the page afresh, with what it now shows and allows. */}
					<Outlet key={workspace?.role} />
				</PageBoundary>
			</SidebarInset>
		</SidebarProvider>
	);
}

/** On a phone the menu covers the page, so it closes whenever another page opens. */
function CloseOnArrival({ pathname }: { pathname: string }) {
	const { setOpenMobile } = useSidebar();
	useEffect(() => setOpenMobile(false), [pathname]);
	return null;
}
