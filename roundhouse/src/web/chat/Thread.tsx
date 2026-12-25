import { ArrowDown, DotsThree, List, PencilSimple } from "@phosphor-icons/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { ChatMessage, Thread as ThreadData } from "../../shared/chat.ts";
import { api, read } from "../lib/data.ts";
import { Button, Dialog, Empty, Field, IconButton, Lamp, Loading, Menu, Problem, say } from "../ui/index.tsx";
import { type Again, Answer } from "./Answer.tsx";
import { byTouch, Composer } from "./Composer.tsx";
import { type Usable, useThread } from "./data.ts";
import { onProseClick, wraps } from "./Markdown.tsx";

const trouble = (error: unknown) => {
	say(error instanceof Error ? error.message : String(error));
};
const time = (at: string) =>
	new Date(at).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Follows the end while the person is there, and leaves them alone when they scrolled up to read. */
function useFollow(ready: boolean) {
	const frame = useRef<HTMLDivElement>(null);
	const inner = useRef<HTMLDivElement>(null);
	const at = useRef({ stuck: true, top: 0 });
	const [away, setAway] = useState(false);
	const toEnd = useCallback(() => {
		const box = frame.current;
		if (!box) return;
		at.current.stuck = true;
		box.scrollTop = box.scrollHeight;
		at.current.top = box.scrollTop;
		setAway(false);
	}, []);
	useLayoutEffect(() => {
		const box = frame.current;
		if (!ready || !box || !inner.current) return;
		toEnd();
		const room = () => box.scrollHeight - box.scrollTop - box.clientHeight;
		const show = () => setAway(!at.current.stuck && room() > 80);
		const onScroll = () => {
			const moved = box.scrollTop - at.current.top;
			at.current.top = box.scrollTop;
			// Text that just arrived also leaves room below, so only going up counts as leaving (when text goes
			// away the page ends up lower too, but then there is no room below). And only going down
			// counts as coming back: the first pixels of a way up are still close to the end, and our own scrolling
			// (which doesn't move from where it was noted) is reported late.
			if (moved < -1 && room() > 1) at.current.stuck = false;
			else if (moved > 1 && room() < 24) at.current.stuck = true;
			show();
		};
		// Before the scroll it causes, so that text arriving in between doesn't pull the page back down.
		const onWheel = (event: WheelEvent) => {
			if (event.deltaY < 0 && box.scrollTop > 0) at.current.stuck = false;
		};
		box.addEventListener("scroll", onScroll, { passive: true });
		box.addEventListener("wheel", onWheel, { passive: true });
		const sizes = new ResizeObserver(() => {
			if (at.current.stuck) {
				box.scrollTop = box.scrollHeight;
				at.current.top = box.scrollTop;
			} else show();
		});
		sizes.observe(inner.current);
		sizes.observe(box);
		return () => {
			box.removeEventListener("scroll", onScroll);
			box.removeEventListener("wheel", onWheel);
			sizes.disconnect();
		};
	}, [ready, toEnd]);
	return { frame, inner, away, toEnd };
}

export function Thread(props: { id: string; usable: Usable; onList: () => void }) {
	const { id, usable } = props;
	const param = { id };
	const { data, error, refetch } = useThread(id);
	const { frame, inner, away, toEnd } = useFollow(!!data);
	const [editing, setEditing] = useState(false);
	const writing = !!data?.writing;

	const stop = useCallback(() => {
		read(api.chat[":id"].stop.$post({ param: { id } })).catch(trouble);
	}, [id]);
	useEffect(() => {
		if (!writing) return;
		const onKey = (event: KeyboardEvent) => {
			// Escape in an open menu or dialog closes that instead.
			if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector(".popover, .veil"))
				stop();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [writing, stop]);

	const undo = useCallback(
		(what: string, cut: string | null) => {
			if (!cut) return;
			say(what, {
				label: "Undo",
				run: () => void read(api.chat[":id"].undo.$post({ param: { id }, json: { cut } })).catch(trouble),
			});
		},
		[id],
	);
	const hadText = !!data?.messages.at(-1)?.text;
	const again = useCallback(
		(how: Again) => {
			read(api.chat[":id"].again.$post({ param: { id }, json: how }))
				.then(({ cut }) => {
					toEnd();
					if (hadText) undo("Answering again. The last answer is put aside.", cut);
				})
				.catch(trouble);
		},
		[id, hadText, toEnd, undo],
	);
	const send = useCallback(
		async (text: string, images: { mime: string; data: string }[] = []) => {
			await read(
				api.chat[":id"].messages.$post({
					param: { id },
					json: { text, images: images.map(({ mime, data }) => ({ mime: mime as "image/png", data })) },
				}),
			);
			toEnd();
		},
		[id, toEnd],
	);
	const quick = useCallback((text: string) => void send(text).catch(trouble), [send]);
	const change = (json: { model?: string; private?: boolean }) =>
		void read(api.chat[":id"].$patch({ param, json })).catch(trouble);

	if (error && !data) {
		return (
			<div className="chat-thread">
				<div className="chat-scroll">
					<header>
						<Conversations onPress={props.onList} />
						<h1>Conversation</h1>
					</header>
					<Problem error={error} retry={() => void refetch()} />
				</div>
			</div>
		);
	}
	if (!data) {
		return (
			<div className="chat-thread" aria-busy="true">
				<h1 className="sr">Chat</h1>
				<Loading>Reading the conversation…</Loading>
			</div>
		);
	}
	const lastAsked = data.messages.findLast((one) => one.role === "user");
	const last = data.messages.at(-1);
	return (
		<div className="chat-thread">
			<div className="chat-scroll" ref={frame}>
				<div ref={inner}>
					<Title thread={data} onList={props.onList} />
					{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: catches the clicks of the buttons in code blocks */}
					<div className={`chat-messages ${wraps() ? "wrap" : ""}`} onClick={onProseClick}>
						{data.messages.map((message) => (
							<article
								key={message.id}
								className={message.role}
								aria-label={message.role === "user" ? "You" : "Answer"}
							>
								{message.role === "user" && (
									<time dateTime={message.at} title={new Date(message.at).toLocaleString("en-US")}>
										{time(message.at)}
									</time>
								)}
								{message.role === "assistant" ? (
									<Answer
										conversation={id}
										message={message}
										usable={usable}
										last={message === last}
										tokens={data.tokens}
										onAgain={again}
										onSay={quick}
									/>
								) : (
									<Question
										conversation={id}
										message={message}
										editing={editing && message === lastAsked}
										onEdit={message === lastAsked && !writing ? setEditing : undefined}
										onSave={async (text) => {
											const { cut } = await read(api.chat[":id"].edit.$post({ param, json: { text } }));
											setEditing(false);
											toEnd();
											undo("Your message was changed.", cut);
										}}
									/>
								)}
							</article>
						))}
					</div>
				</div>
			</div>
			<p className="sr" role="status">
				{writing ? "An answer is being written." : last?.state === "done" ? "The answer is finished." : ""}
			</p>
			<div className="chat-foot">
				{away && (
					<IconButton label="Newest" className="to-end" onPress={toEnd}>
						<ArrowDown size={18} />
					</IconButton>
				)}
				<Composer
					name={id}
					usable={usable}
					model={data.model}
					private={data.private}
					writing={writing}
					tokens={data.tokens}
					onModel={(model) => change({ model })}
					onPrivate={(on) => change({ private: on })}
					onSend={send}
					onStop={stop}
					onEditLast={writing || !lastAsked ? undefined : () => setEditing(true)}
				/>
			</div>
		</div>
	);
}

/** On a phone the list isn't beside the conversation. */
export const Conversations = ({ onPress }: { onPress: () => void }) => (
	<Button small look="bare" className="to-list" onPress={onPress}>
		<List size={18} aria-hidden /> Conversations
	</Button>
);

function Title({ thread, onList }: { thread: ThreadData; onList: () => void }) {
	const tools = useTools(thread);
	return (
		<header>
			<Conversations onPress={onList} />
			<title>{`${thread.title} · Roundhouse`}</title>
			<h1>{thread.title}</h1>
			{tools}
		</header>
	);
}

/** Rename and delete, behind one button. */
export function useTools(one: { id: string; title: string }, small = false) {
	const [name, setName] = useState<string | null>(null);
	const navigate = useNavigate();
	const param = { id: one.id };
	const rename = () => {
		if (!name?.trim()) return;
		read(api.chat[":id"].$patch({ param, json: { title: name } })).then(() => setName(null), trouble);
	};
	const remove = async () => {
		const here = location.pathname === `/chat/${one.id}`;
		if (here) await navigate("/chat", { flushSync: true }); // first, or the open page would read what is gone
		await read(api.chat[":id"].$delete({ param }));
		say("Conversation deleted.", {
			label: "Undo",
			run: () => {
				read(api.chat[":id"].restore.$post({ param })).then(() => {
					if (here) navigate(`/chat/${one.id}`);
				}, trouble);
			},
		});
	};
	return (
		<>
			<Menu
				button={
					<Button look="bare" small={small} className="icon" aria-label={`More for ${one.title}`}>
						<DotsThree size={20} weight="bold" />
					</Button>
				}
				items={[
					{ id: "rename", label: "Rename", onAction: () => setName(one.title) },
					{ id: "delete", label: "Delete", onAction: () => void remove().catch(trouble) },
				]}
			/>
			<Dialog
				open={name !== null}
				onClose={() => setName(null)}
				title="Rename conversation"
				actions={
					<>
						<Button onPress={() => setName(null)}>Cancel</Button>
						<Button look="main" isDisabled={!name?.trim()} onPress={rename}>
							Rename
						</Button>
					</>
				}
			>
				<Field
					label="Name"
					value={name ?? ""}
					onChange={setName}
					autoFocus
					onKeyDown={(event) => {
						if (event.key === "Enter") rename();
						else event.continuePropagation();
					}}
				/>
			</Dialog>
		</>
	);
}

function Question(props: {
	conversation: string;
	message: ChatMessage;
	editing: boolean;
	onEdit?: (on: boolean) => void;
	onSave: (text: string) => Promise<void>;
}) {
	const { message } = props;
	return (
		<div className="chat-question">
			{message.images > 0 && (
				<ul className="pictures">
					{Array.from({ length: message.images }, (_, i) => {
						const source = `/api/chat/${props.conversation}/messages/${message.id}/images/${i}`;
						return (
							<li key={source}>
								<a href={source} target="_blank" rel="noopener noreferrer">
									<img src={source} alt={`${i + 1} you sent`} />
								</a>
							</li>
						);
					})}
				</ul>
			)}
			{props.editing && props.onEdit ? (
				<Editor text={message.text} onSave={props.onSave} onCancel={() => props.onEdit!(false)} />
			) : (
				<>
					{message.text && <Asked text={message.text} />}
					{props.onEdit && (
						<IconButton small className="edit" label="Edit message" onPress={() => props.onEdit!(true)}>
							<PencilSimple size={17} />
						</IconButton>
					)}
				</>
			)}
		</div>
	);
}

/** What the person wrote, as they wrote it. Only fenced code looks different. */
function Asked({ text }: { text: string }) {
	const parts = text.split(/^```[^\n`]*\n([\s\S]*?)\n?(?:^```[ \t]*$|$(?![\s\S]))/m);
	return (
		<div className={`asked ${text.length > 280 ? "long" : ""}`}>
			{parts.map((part, i) =>
				i % 2 ? <pre key={i}>{part}</pre> : part.trim() && <p key={i}>{part.trim()}</p>,
			)}
		</div>
	);
}

function Editor(props: { text: string; onSave: (text: string) => Promise<void>; onCancel: () => void }) {
	const [text, setText] = useState(props.text);
	const box = useRef<HTMLTextAreaElement>(null);
	useLayoutEffect(() => {
		box.current!.focus();
		box.current!.setSelectionRange(box.current!.value.length, box.current!.value.length);
	}, []);
	useLayoutEffect(() => {
		box.current!.style.height = "auto";
		box.current!.style.height = `${box.current!.scrollHeight + 2}px`;
	}, [text]);
	const save = () => void props.onSave(text).catch(trouble);
	return (
		<div className="editor">
			<textarea
				ref={box}
				className="input"
				aria-label="Edit your message"
				value={text}
				onChange={(event) => setText(event.target.value)}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) return;
					if (event.key === "Escape") props.onCancel();
					if (event.key === "Enter" && !event.shiftKey && !byTouch()) {
						event.preventDefault();
						save();
					}
				}}
			/>
			<div className="actions">
				<Button small look="main" onPress={save}>
					Send again
				</Button>
				<Button small onPress={props.onCancel}>
					Cancel
				</Button>
			</div>
		</div>
	);
}

/** Nothing can answer yet. */
export const NoModels = ({ providers }: { providers: Usable["providers"] }) => {
	const navigate = useNavigate();
	const loading = [...providers.values()].find((one) => one.enabled && one.health === "loading");
	if (loading)
		return (
			<Empty>
				<Lamp state="work">{loading.name} is loading its model</Lamp>
				<br />
				You can ask as soon as it is in memory. This page notices by itself.
			</Empty>
		);
	return (
		<Empty
			action={
				<Button look="main" onPress={() => navigate("/models")}>
					Add a model
				</Button>
			}
		>
			There is no model to talk to yet. Add a key for a cloud service, or run a model on this machine. Then
			come back here and ask.
		</Empty>
	);
};
