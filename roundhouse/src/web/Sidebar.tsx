// On every page: where you can go, what waits for you, and how much is left.
import { cn } from "cn";
import { EllipsisIcon, LoaderCircleIcon, SearchIcon, SquarePenIcon } from "lucide-react";
import { lazy, Suspense, useDeferredValue, useEffect, useState } from "react";
import { SearchField } from "react-aria-components";
import { useLocation } from "react-router";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuBadge,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from "@/components/ui/sidebar";
import type { Conversation } from "../shared/chat.ts";
import { useList } from "./chat/data.ts";
import { byDay } from "./chat/days.ts";
import { Tools } from "./chat/tools.tsx";
import { api, read, useLive } from "./lib/data.ts";
import { ModePicker } from "./Mode.tsx";
import { routes } from "./routes.tsx";
import { Problem } from "./ui/index.tsx";

const Jump = lazy(() => import("./Jump.tsx"));
const apple = /Mac|iP(hone|ad)/.test(navigator.platform);

export const useBoard = () =>
	useLive(["board"], ["projects", "tasks", "landings", "approvals"], () => read(api.board.$get()));

export function AppSidebar({ signedIn }: { signedIn: boolean }) {
	const { pathname } = useLocation();
	const { setOpenMobile } = useSidebar();
	const [jumping, setJumping] = useState(false);
	const page = pathname.split("/")[1];

	// On a phone it lies over the page that was just chosen.
	useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
	useEffect(() => {
		const press = (event: KeyboardEvent) => {
			if (event.key !== "k" || !(apple ? event.metaKey : event.ctrlKey) || event.shiftKey || event.altKey)
				return;
			event.preventDefault();
			setJumping((on) => !on);
		};
		window.addEventListener("keydown", press);
		return () => window.removeEventListener("keydown", press);
	}, []);

	return (
		<Sidebar collapsible="icon" role="complementary" aria-label="Sidebar">
			<SidebarHeader className="gap-1 pt-3">
				<SidebarMenu>
					<SidebarMenuItem>
						<SidebarMenuButton
							href="/"
							className="font-semibold text-[0.9375rem] text-foreground"
							tooltip="Roundhouse"
						>
							<Mark />
							<span>Roundhouse</span>
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
				{signedIn && (
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton href="/chat" tooltip="New chat">
								<SquarePenIcon />
								<span>New chat</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
						<SidebarMenuItem>
							<SidebarMenuButton onPress={() => setJumping(true)} tooltip="Go to">
								<SearchIcon />
								<span className="flex-1">Go to</span>
								<Kbd className="group-data-[collapsible=icon]:hidden pointer-coarse:hidden">
									{apple ? "⌘K" : "Ctrl K"}
								</Kbd>
							</SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
				)}
			</SidebarHeader>
			<SidebarContent>
				<SidebarGroup className="py-1">
					<nav aria-label="Pages">
						<SidebarMenu>
							{routes.map(({ path, name, icon: Icon }) => (
								<SidebarMenuItem key={path}>
									<SidebarMenuButton
										href={`/${path}`}
										isActive={page === path}
										aria-current={page === path ? "page" : undefined}
										tooltip={name}
										className="pointer-coarse:h-10"
									>
										<Icon aria-hidden />
										<span>{name}</span>
										{path === "board" && <NeedsYou />}
									</SidebarMenuButton>
								</SidebarMenuItem>
							))}
						</SidebarMenu>
					</nav>
				</SidebarGroup>
				{signedIn && (
					<div className="contents group-data-[collapsible=icon]:hidden">
						{page === "chat" ? (
							<Conversations at={pathname} />
						) : (
							<>
								<Projects at={pathname} />
								<Recent />
							</>
						)}
					</div>
				)}
			</SidebarContent>
			{signedIn && (
				<SidebarFooter className="border-t p-4 group-data-[collapsible=icon]:hidden">
					<ModePicker small />
				</SidebarFooter>
			)}
			{jumping && (
				<Suspense>
					<Jump onClose={() => setJumping(false)} />
				</Suspense>
			)}
		</Sidebar>
	);
}

/** A roundhouse from above: tracks that meet at a turntable. */
const Mark = () => (
	<svg
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.75"
		strokeLinecap="round"
		aria-hidden
	>
		<circle cx="8" cy="10" r="3.25" />
		<path d="M8 6.75V1.5M5.3 8.1 1.75 4.9M10.7 8.1l3.55-3.2" />
	</svg>
);

/** Tasks that wait for a person, on every page. It asks also when nobody is signed in: that is how it is noticed that someone is. */
function NeedsYou() {
	const { data } = useBoard();
	if (!data?.needsYou) return null;
	return (
		<span
			data-slot="count"
			className="ml-auto rounded-sm bg-attention/15 px-1.5 font-medium text-attention text-xs group-data-[collapsible=icon]:hidden"
		>
			{data.needsYou}
			<span className="sr-only"> waiting for you</span>
		</span>
	);
}

function Projects({ at }: { at: string }) {
	const { data } = useBoard();
	if (!data?.projects.length) return null;
	return (
		<SidebarGroup className="py-1">
			<SidebarGroupLabel>Projects</SidebarGroupLabel>
			<SidebarGroupContent>
				<SidebarMenu>
					{data.projects.slice(0, 8).map((one) => (
						<SidebarMenuItem key={one.id}>
							<SidebarMenuButton
								href={`/board/${one.id}`}
								isActive={at.startsWith(`/board/${one.id}/`) || at === `/board/${one.id}`}
							>
								<span className="truncate">{one.name}</span>
							</SidebarMenuButton>
							{one.needsYou > 0 && (
								<SidebarMenuBadge className="text-attention!">
									{one.needsYou}
									<span className="sr-only"> waiting for you</span>
								</SidebarMenuBadge>
							)}
						</SidebarMenuItem>
					))}
				</SidebarMenu>
			</SidebarGroupContent>
		</SidebarGroup>
	);
}

function Recent() {
	const { data } = useList("");
	if (!data?.length) return null;
	return (
		<SidebarGroup className="py-1">
			<SidebarGroupLabel>Recent chats</SidebarGroupLabel>
			<SidebarGroupContent>
				<SidebarMenu>
					{data.slice(0, 6).map((one) => (
						<Line key={one.id} one={one} />
					))}
				</SidebarMenu>
			</SidebarGroupContent>
		</SidebarGroup>
	);
}

/** On the Chat page: all of them, by day, and what was said in them can be searched. */
function Conversations({ at }: { at: string }) {
	const [search, setSearch] = useState("");
	const looking = useDeferredValue(search.trim());
	const { data, error, refetch } = useList(looking);
	return (
		<nav aria-label="Conversations" className="grid gap-1 pt-2 pb-4">
			<SearchField aria-label="Search conversations" value={search} onChange={setSearch} className="px-2">
				<InputGroup className="bg-background">
					<InputGroupInput placeholder="Search conversations" />
					<InputGroupAddon>
						<SearchIcon aria-hidden />
					</InputGroupAddon>
				</InputGroup>
			</SearchField>
			{error && <Problem error={error} retry={() => void refetch()} />}
			{data?.length === 0 && (
				<p className="px-4 py-2 text-muted-foreground">
					{looking ? `Nothing about “${looking}”.` : "Your conversations will be listed here."}
				</p>
			)}
			{byDay(data ?? []).map(([day, those]) => (
				<SidebarGroup key={`${day}-${those[0]!.id}`} className="py-0">
					<SidebarGroupLabel elementType="h2">{day}</SidebarGroupLabel>
					<SidebarMenu>
						{those.map((one) => (
							<Line key={one.id} one={one} here={at === `/chat/${one.id}`} tools />
						))}
					</SidebarMenu>
				</SidebarGroup>
			))}
		</nav>
	);
}

function Line({ one, here, tools }: { one: Conversation; here?: boolean; tools?: boolean }) {
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				href={`/chat/${one.id}`}
				isActive={here}
				aria-current={here ? "page" : undefined}
				className={cn("pointer-coarse:h-10", here && "font-medium")}
			>
				{one.writing && (
					<LoaderCircleIcon aria-label="Being answered" className="animate-spin text-running" />
				)}
				<span className="truncate">{one.title}</span>
			</SidebarMenuButton>
			{tools && (
				<Tools
					one={one}
					button={
						<SidebarMenuAction showOnHover aria-label={`More for ${one.title}`}>
							<EllipsisIcon />
						</SidebarMenuAction>
					}
				/>
			)}
		</SidebarMenuItem>
	);
}
