// Ctrl K or Cmd K: type a few letters of a page, a project or a conversation, and go there.
import { FolderGit2Icon, KanbanIcon, MessageSquareIcon, SquarePenIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { useList } from "./chat/data.ts";
import { routes } from "./routes.tsx";
import { useBoard } from "./Sidebar.tsx";

export default function Jump({ onClose }: { onClose: () => void }) {
	const navigate = useNavigate();
	const projects = useBoard().data?.projects ?? [];
	const chats = useList("").data ?? [];
	const item = (to: string, name: string, icon: ReactNode, note?: ReactNode) => (
		<CommandItem key={to} id={to} textValue={name}>
			{icon}
			<span className="truncate">{name}</span>
			{note && <span className="ml-auto shrink-0 text-muted-foreground text-xs">{note}</span>}
		</CommandItem>
	);
	return (
		<CommandDialog
			open
			onOpenChange={(open) => !open && onClose()}
			title="Go to"
			description=""
			className="sm:max-w-xl"
		>
			<Command>
				<CommandInput placeholder="A page, a project or a conversation" />
				<CommandList
					aria-label="Go to"
					className="max-h-[min(26rem,60dvh)]"
					renderEmptyState={() => <CommandEmpty>Nothing by that name.</CommandEmpty>}
					onAction={(to) => {
						onClose();
						void navigate(String(to));
					}}
				>
					<CommandGroup heading="Pages">
						{item("/chat", "New chat", <SquarePenIcon aria-hidden />)}
						{item("/board/overview", "All projects", <KanbanIcon aria-hidden />)}
						{routes
							.filter((one) => one.path !== "chat")
							.map(({ path, name, icon: Icon }) => item(`/${path}`, name, <Icon aria-hidden />))}
					</CommandGroup>
					{projects.length > 0 && (
						<CommandGroup heading="Projects">
							{projects.map((one) =>
								item(
									`/board/${one.id}`,
									one.name,
									<FolderGit2Icon aria-hidden />,
									one.needsYou > 0 && <span className="text-attention">{one.needsYou} waiting for you</span>,
								),
							)}
						</CommandGroup>
					)}
					{chats.length > 0 && (
						<CommandGroup heading="Conversations">
							{chats
								.slice(0, 50)
								.map((one) => item(`/chat/${one.id}`, one.title, <MessageSquareIcon aria-hidden />))}
						</CommandGroup>
					)}
				</CommandList>
			</Command>
		</CommandDialog>
	);
}
