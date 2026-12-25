import { ChevronsUpDown, Plus } from "lucide-react";
import { Link, useNavigate } from "react-router";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { useMe } from "@/lib/me";
import type { Workspace } from "../../shared/schemas";

const newWorkspace = (
	<Link to="/new">
		<Plus />
		New workspace
	</Link>
);

/** Names the workspace on screen, and opens another one or the page for making one. */
export function WorkspaceSwitcher({ current }: { current?: Workspace }) {
	const { me } = useMe();
	const navigate = useNavigate();
	if (!current) return <SidebarMenuButton asChild>{newWorkspace}</SidebarMenuButton>;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<SidebarMenuButton>
					<span className="sr-only">Switch workspace:</span>{" "}
					<span className="flex-1 truncate font-semibold">{current.name}</span>
					<ChevronsUpDown />
				</SidebarMenuButton>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-56">
				<DropdownMenuRadioGroup value={current.id} onValueChange={(id) => navigate(`/w/${id}`)}>
					{me?.workspaces.map((w) => (
						<DropdownMenuRadioItem key={w.id} value={w.id}>
							<span className="truncate">{w.name}</span>
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
				<DropdownMenuSeparator />
				<DropdownMenuItem asChild>{newWorkspace}</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
