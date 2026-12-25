import { MagnifyingGlass, Plus, X } from "@phosphor-icons/react";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { Input, SearchField } from "react-aria-components";
import { NavLink, useNavigate, useParams } from "react-router";
import type { Conversation } from "../../shared/chat.ts";
import { Composer, choices } from "../chat/Composer.tsx";
import { type Usable, useGrowth, useList, useModels } from "../chat/data.ts";
import { byDay } from "../chat/days.ts";
import { Conversations, NoModels, Thread, useTools } from "../chat/Thread.tsx";
import { api, read } from "../lib/data.ts";
import { Button, IconButton, Lamp, Problem } from "../ui/index.tsx";
import "./Chat.css";

export default function Chat() {
	const id = useParams()["*"]?.split("/")[0] || null;
	const [listing, setListing] = useState(false); // on a phone
	const models = useModels();
	const page = useRef<HTMLElement>(null);
	useGrowth();
	useKeyboardRoom(page);
	const showList = () => setListing(true);
	return (
		<main className={`page chat ${listing ? "listing" : ""}`} ref={page}>
			<Sidebar onClose={() => setListing(false)} />
			{id ? (
				<Thread key={id} id={id} usable={models.usable} onList={showList} />
			) : (
				<New
					usable={models.usable}
					state={models.error ? "error" : models.data ? "ready" : "loading"}
					error={models.error}
					onRetry={() => void models.refetch()}
					onList={showList}
				/>
			)}
		</main>
	);
}

/** iPhones slide the keyboard over the page without telling the layout, so the message box would be under it. */
function useKeyboardRoom(page: React.RefObject<HTMLElement | null>) {
	useEffect(() => {
		const view = window.visualViewport;
		if (!view) return;
		const fit = () => {
			const box = page.current;
			if (!box) return;
			const hidden = box.getBoundingClientRect().bottom - (view.offsetTop + view.height);
			box.style.setProperty("--keyboard", `${view.scale === 1 ? Math.max(0, Math.round(hidden)) : 0}px`);
		};
		view.addEventListener("resize", fit);
		view.addEventListener("scroll", fit);
		return () => {
			view.removeEventListener("resize", fit);
			view.removeEventListener("scroll", fit);
		};
	}, [page]);
}

function New(props: {
	usable: Usable;
	state: "loading" | "ready" | "error";
	error: unknown;
	onRetry: () => void;
	onList: () => void;
}) {
	const [model, setModel] = useState("auto");
	const [stays, setStays] = useState(false);
	const navigate = useNavigate();
	const { list, providers } = props.usable;
	const awake = list.filter((one) => providers.get(one.provider)?.health !== "down");
	return (
		<div className="chat-new">
			<title>Chat · Roundhouse</title>
			<header>
				<Conversations onPress={props.onList} />
				<h1>Chat</h1>
			</header>
			{props.state === "error" && <Problem error={props.error} retry={props.onRetry} />}
			{props.state === "ready" && !list.length && <NoModels providers={props.usable.providers} />}
			{list.length > 0 && (
				<>
					<Composer
						name="new"
						usable={props.usable}
						model={model}
						private={stays}
						onModel={setModel}
						onPrivate={(on) => {
							setStays(on);
							if (on && !list.find((one) => one.id === model)?.local) setModel("auto");
						}}
						onSend={async (text, images) => {
							const { id } = await read(
								api.chat.$post({
									json: {
										text,
										images: images.map(({ mime, data }) => ({ mime, data })),
										model,
										private: stays,
									},
								}),
							);
							navigate(`/chat/${id}`);
						}}
					/>
					<p className="quiet">{choices(awake.filter((one) => !stays || one.local))}</p>
				</>
			)}
		</div>
	);
}

function Sidebar({ onClose }: { onClose: () => void }) {
	const [search, setSearch] = useState("");
	const looking = useDeferredValue(search.trim());
	const { data, error, refetch } = useList(looking);
	const navigate = useNavigate();
	return (
		<aside className="chat-list" aria-label="Conversations">
			<div className="top">
				<h1>Conversations</h1>
				<Button
					onPress={() => {
						onClose();
						navigate("/chat");
					}}
				>
					<Plus size={16} aria-hidden /> New chat
				</Button>
				<IconButton label="Close the list" className="close" onPress={onClose}>
					<X size={18} />
				</IconButton>
				<SearchField aria-label="Search conversations" value={search} onChange={setSearch}>
					<MagnifyingGlass size={16} aria-hidden />
					<Input className="input" placeholder="Search" />
				</SearchField>
			</div>
			<nav aria-label="Conversations">
				{error && <Problem error={error} retry={() => void refetch()} />}
				{data?.length === 0 && (
					<p className="none quiet">
						{looking ? `Nothing about “${looking}”.` : "Your conversations will be listed here."}
					</p>
				)}
				{byDay(data ?? []).map(([day, those]) => (
					<section key={`${day}-${those[0]!.id}`}>
						<h2>{day}</h2>
						<ul>
							{those.map((one) => (
								<Line key={one.id} one={one} onOpen={onClose} />
							))}
						</ul>
					</section>
				))}
			</nav>
		</aside>
	);
}

function Line({ one, onOpen }: { one: Conversation; onOpen: () => void }) {
	const tools = useTools(one, true);
	return (
		<li>
			<NavLink to={`/chat/${one.id}`} onClick={onOpen} title={one.title}>
				<span>{one.title}</span>
				{one.writing && (
					<Lamp state="work">
						<span className="sr">Being answered</span>
					</Lamp>
				)}
			</NavLink>
			{tools}
		</li>
	);
}
