import { ChevronsUpDown, House, LogOut, Settings, SunMoon, UserRound } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect } from "react";
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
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
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";
import { Loading } from "./app";
import { PageBoundary } from "./ErrorBoundary";

/** Add a page to the menu here, and its route in main.tsx. */
const MENU = [
	{ to: "", label: "Home", icon: House },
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

/** Pages outside a workspace, such as /account, keep showing the one the person came from. */
const LAST_WORKSPACE = "last-workspace";

const isWithin = (pathname: string, page: string) =>
	pathname === page || pathname.startsWith(`${page}/`);

/** On a phone the menu covers the page, so it closes when the person has picked something. */
function CloseMenuOnArrival() {
	const { pathname } = useLocation();
	const { setOpenMobile } = useSidebar();
	useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
	return null;
}

/** The frame around every signed-in page: workspace switcher, menu, account and sign out. */
export function Shell() {
	const { workspaceId } = useParams();
	const { pathname } = useLocation();
	const { me, reload } = useMe();
	const navigate = useNavigate();
	useEffect(() => {
		if (workspaceId) localStorage.setItem(LAST_WORKSPACE, workspaceId);
	}, [workspaceId]);
	if (!me) return <Navigate to="/login" replace />;
	const shown = workspaceId ?? localStorage.getItem(LAST_WORKSPACE);
	const workspace =
		me.workspaces.find((w) => w.id === shown) ?? (workspaceId ? undefined : me.workspaces[0]);
	if (workspaceId && !workspace) return <Navigate to="/" replace />;
	const signOut = async () => {
		await api("POST", "/auth/logout");
		await reload();
	};
	return (
		<SidebarProvider>
			<CloseMenuOnArrival />
			<Sidebar role="navigation" aria-label="Main">
				<SidebarHeader>
					{workspace ? (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<SidebarMenuButton>
									<span className="sr-only">Switch workspace:</span>{" "}
									<span className="flex-1 truncate font-semibold">{workspace.name}</span>
									<ChevronsUpDown />
								</SidebarMenuButton>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="start" className="w-56">
								{me.workspaces.map((w) => (
									<DropdownMenuItem key={w.id} onSelect={() => navigate(`/w/${w.id}`)}>
										{w.name}
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
					) : (
						<SidebarMenuButton asChild>
							<Link to="/new">Create a workspace</Link>
						</SidebarMenuButton>
					)}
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
									</SidebarMenuItem>
								))}
						</SidebarMenu>
					</SidebarGroup>
				</SidebarContent>
				<SidebarFooter>
					<SidebarMenu>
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
						<ThemeMenu />
						<SidebarMenuItem>
							<SidebarMenuButton onClick={signOut}>
								<LogOut />
								<span>Sign out</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarFooter>
			</Sidebar>
			<SidebarInset>
				<PageBoundary fallback={<Loading />}>
					<Outlet />
				</PageBoundary>
			</SidebarInset>
		</SidebarProvider>
	);
}
