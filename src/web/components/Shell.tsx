import { ChevronsUpDown, House, LogOut, Settings, Users } from "lucide-react";
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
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
} from "@/components/ui/sidebar";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";
import { Loading } from "./app";
import { PageBoundary } from "./ErrorBoundary";
import { ThemeSelect } from "./ThemeSelect";

/** Add a page to the menu here, and its route in main.tsx. */
const MENU = [
	{ to: "", label: "Home", icon: House },
	{ to: "/members", label: "Members", icon: Users },
	{ to: "/settings", label: "Settings", icon: Settings },
];

/** The frame around every signed-in page: workspace switcher, menu and sign out. */
export function Shell() {
	const { workspaceId } = useParams();
	const { pathname } = useLocation();
	const { me, reload } = useMe();
	const navigate = useNavigate();
	if (!me) return <Navigate to="/login" replace />;
	const workspace = me.workspaces.find((w) => w.id === workspaceId);
	if (!workspace) return <Navigate to="/" replace />;
	const signOut = async () => {
		await api("POST", "/auth/logout");
		await reload();
	};
	return (
		<SidebarProvider>
			<Sidebar>
				<SidebarHeader>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<SidebarMenuButton aria-label="Switch workspace">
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
				</SidebarHeader>
				<SidebarContent>
					<SidebarGroup>
						<SidebarMenu>
							{MENU.map(({ to, label, icon: Icon }) => (
								<SidebarMenuItem key={to}>
									<SidebarMenuButton asChild isActive={pathname === `/w/${workspace.id}${to}`}>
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
					<ThemeSelect />
					<p className="truncate px-2 text-xs text-muted-foreground">{me.user.email}</p>
					<SidebarMenuButton onClick={signOut}>
						<LogOut />
						<span>Sign out</span>
					</SidebarMenuButton>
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
