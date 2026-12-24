import { ChevronsUpDown, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ErrorNote, TextField } from "@/components/app";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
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
import { api } from "@/lib/api";
import { fields, useAction } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import type { Workspace } from "../../shared/schemas";

/** Names the workspace on screen, and opens another one or makes a new one. */
export function WorkspaceSwitcher({ current }: { current?: Workspace }) {
	const { me, reload } = useMe();
	const navigate = useNavigate();
	const button = useRef<HTMLButtonElement>(null);
	const [creating, setCreating] = useState(false);
	const create = useAction(async (input: object) => {
		const { id } = await api<{ id: string }>("POST", "/workspaces", input);
		await reload();
		setCreating(false);
		navigate(`/w/${id}`);
	});
	return (
		<>
			{current ? (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<SidebarMenuButton ref={button} aria-label="Switch workspace">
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
						<DropdownMenuItem onSelect={() => setCreating(true)}>
							<Plus />
							New workspace
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			) : (
				<SidebarMenuButton ref={button} onClick={() => setCreating(true)}>
					<Plus />
					New workspace
				</SidebarMenuButton>
			)}
			<Dialog open={creating} onOpenChange={setCreating}>
				<DialogContent onCloseAutoFocus={() => button.current?.focus()}>
					<DialogHeader>
						<DialogTitle>New workspace</DialogTitle>
						<DialogDescription>
							It has its own members, settings and billing. You'll be its owner.
						</DialogDescription>
					</DialogHeader>
					<form onSubmit={(e) => create.run(fields(e))} className="space-y-4">
						<TextField label="Workspace name" name="name" maxLength={80} required />
						<ErrorNote>{create.error}</ErrorNote>
						<DialogFooter>
							<Button type="submit" disabled={create.busy}>
								Create workspace
							</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</>
	);
}
