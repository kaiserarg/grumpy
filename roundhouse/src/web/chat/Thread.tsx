import { cn } from "cn";
import { ArrowDownIcon, PencilIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Textarea } from "@/components/ui/textarea";
import type { ChatMessage } from "../../shared/chat.ts";
import { api, read } from "../lib/data.ts";
import { Bar, Button, Empty, IconButton, Lamp, Loading, Problem, say } from "../ui/index.tsx";
import { type Again, Answer } from "./Answer.tsx";
import { byTouch, Composer } from "./Composer.tsx";
import { type Usable, useThread } from "./data.ts";
import { onProseClick, wraps } from "./Markdown.tsx";
import { Tools } from "./tools.tsx";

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

export function Thread({ id, usable }: { id: string; usable: Usable }) {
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
			if (
				event.key === "Escape" &&
				!event.defaultPrevented &&
				!document.querySelector("[role=dialog], [role=menu]")
			)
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

	if (error && !data)
		return (
			<>
				<Bar title="Conversation" />
				<div className="mx-auto w-full max-w-3xl p-4">
					<Problem error={error} retry={() => void refetch()} />
				</div>
			</>
		);
	if (!data)
		return (
			<>
				<Bar title={<span className="sr-only">Chat</span>} />
				<div className="mx-auto w-full max-w-3xl p-4">
					<Loading>Reading the conversation…</Loading>
				</div>
			</>
		);
	const lastAsked = data.messages.findLast((one) => one.role === "user");
	const last = data.messages.at(-1);
	return (
		<>
			<title>{`${data.title} · Roundhouse`}</title>
			<Bar title={<span className="line-clamp-1">{data.title}</span>}>
				<Tools one={data} />
			</Bar>
			{/* No overflow anchor: useFollow keeps to the end itself. */}
			<div
				ref={frame}
				data-slot="chat-scroll"
				className="relative min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
			>
				<div ref={inner}>
					{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: catches the clicks of the buttons in code blocks */}
					<div
						className={cn("mx-auto grid max-w-3xl gap-8 px-4 pt-8 pb-10", wraps() && "wrap")}
						onClick={onProseClick}
					>
						{data.messages.map((message) => (
							<article
								key={message.id}
								className="min-w-0"
								aria-label={message.role === "user" ? "You" : "Answer"}
							>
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
			<p className="sr-only" role="status">
				{writing ? "An answer is being written." : last?.state === "done" ? "The answer is finished." : ""}
			</p>
			<div className="relative shrink-0 px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
				{away && (
					<div className="-top-12 absolute inset-x-0 flex justify-center">
						<IconButton label="Newest" className="border-border bg-background shadow-md" onPress={toEnd}>
							<ArrowDownIcon />
						</IconButton>
					</div>
				)}
				<div className="mx-auto max-w-3xl">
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
	if (props.editing && props.onEdit)
		return <Editor text={message.text} onSave={props.onSave} onCancel={() => props.onEdit!(false)} />;
	return (
		<div className="group flex flex-col items-end gap-1.5">
			{message.images > 0 && (
				<ul className="flex flex-wrap justify-end gap-2">
					{Array.from({ length: message.images }, (_, i) => {
						const source = `/api/chat/${props.conversation}/messages/${message.id}/images/${i}`;
						return (
							<li key={source}>
								<a href={source} target="_blank" rel="noopener noreferrer">
									<img
										src={source}
										alt={`${i + 1} you sent`}
										className="max-h-60 max-w-full rounded-lg border sm:max-w-80"
									/>
								</a>
							</li>
						);
					})}
				</ul>
			)}
			{message.text && <Asked text={message.text} />}
			<div className="-mr-1 flex min-h-7 items-center gap-1 text-muted-foreground text-xs">
				<time dateTime={message.at} title={new Date(message.at).toLocaleString("en-US")}>
					{time(message.at)}
				</time>
				{props.onEdit && (
					<IconButton small label="Edit message" onPress={() => props.onEdit!(true)}>
						<PencilIcon className="size-3.5" />
					</IconButton>
				)}
			</div>
		</div>
	);
}

/** What the person wrote, as they wrote it. Only fenced code looks different. */
function Asked({ text }: { text: string }) {
	const parts = text.split(/^```[^\n`]*\n([\s\S]*?)\n?(?:^```[ \t]*$|$(?![\s\S]))/m);
	return (
		<div className="wrap-anywhere grid max-w-[min(36rem,90%)] gap-2.5 whitespace-pre-wrap rounded-xl bg-muted px-4 py-2.5 text-[0.9375rem]/relaxed">
			{parts.map((part, i) =>
				i % 2 ? (
					<pre key={i} className="whitespace-pre-wrap text-[0.8125rem]/relaxed">
						{part}
					</pre>
				) : (
					part.trim() && <p key={i}>{part.trim()}</p>
				),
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
	const save = () => void props.onSave(text).catch(trouble);
	return (
		<div className="grid gap-2">
			<Textarea
				ref={box}
				className="max-h-[50vh] resize-none text-[0.9375rem]/relaxed md:text-[0.9375rem]/relaxed"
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
			<div className="flex justify-end gap-2">
				<Button small onPress={props.onCancel}>
					Cancel
				</Button>
				<Button small look="main" onPress={save}>
					Send again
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
