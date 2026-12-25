import { cn } from "cn";
import { ArrowUpIcon, ChevronDownIcon, ImagePlusIcon, SquareIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileTrigger } from "react-aria-components";
import { Link } from "react-router";
import { imageTypes, maxImages, roughTokens } from "../../shared/chat.ts";
import type { Model } from "../../shared/model.ts";
import { count, short } from "../lib/words.ts";
import { Button, IconButton, Switch, say } from "../ui/index.tsx";
import type { Usable } from "./data.ts";
import { type Picture, picturesIn, readPicture } from "./images.ts";
import { ModelMenu } from "./ModelMenu.tsx";

/** With a finger, Enter is for a new line: there is no Shift to hold. */
export const byTouch = () => matchMedia("(pointer: coarse)").matches;

const link = "underline underline-offset-3";

/** The smallest price that has room, or undefined. */
export const roomFor = (models: Model[], tokens: number, not?: string | null) =>
	models
		.filter((model) => model.context > tokens * 1.1 && model.id !== not)
		.sort((a, b) => (a.price.input ?? 1e9) - (b.price.input ?? 1e9))[0];

export function Composer(props: {
	/** Where the unsent text is kept: a conversation's id, or "new". */
	name: string;
	usable: Usable;
	model: string;
	private: boolean;
	writing?: boolean;
	/** Tokens in the conversation so far. */
	tokens?: number;
	onModel: (id: string) => void;
	onPrivate: (on: boolean) => void;
	onSend: (text: string, images: Picture[]) => Promise<unknown>;
	onStop?: () => void;
	onEditLast?: () => void;
}) {
	const key = `chat-draft:${props.name}`;
	const [text, setText] = useState(() => sessionStorage.getItem(key) ?? "");
	const [pictures, setPictures] = useState<Picture[]>([]);
	const [sending, setSending] = useState(false);
	const [over, setOver] = useState(false);
	const box = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		if (text) sessionStorage.setItem(key, text);
		else sessionStorage.removeItem(key);
	}, [key, text]);
	useEffect(() => {
		if (!byTouch()) box.current?.focus();
	}, []);
	useLayoutEffect(() => {
		const at = box.current!;
		at.style.height = "auto";
		at.style.height = `${at.scrollHeight}px`;
	}, [text]);

	const within = props.usable.list.filter((model) => !props.private || model.local);
	const chosen = within.find((model) => model.id === props.model);
	const inUse = chosen ? [chosen] : within;
	const sees = within.filter((model) => model.images);
	const tokens = (props.tokens ?? 0) + roughTokens(text.length, pictures.length);
	const room = Math.max(0, ...inUse.map((model) => model.context));
	const larger = roomFor(within, tokens, chosen?.id);

	// One thing at a time, the one that matters most first.
	let trouble: ReactNode = null;
	let blocked = false;
	if (!within.length) {
		blocked = true;
		trouble = (
			<>
				No model runs on this machine yet.{" "}
				<Link to="/models" className={link}>
					Add one
				</Link>
				, or let this conversation use the cloud.
			</>
		);
	} else if (pictures.length && !inUse.some((model) => model.images)) {
		blocked = true;
		trouble = sees.length ? (
			<>
				{chosen!.label} can't see images.{" "}
				<Button small onPress={() => props.onModel("auto")}>
					Use Auto
				</Button>
			</>
		) : (
			<>
				None of {props.private ? "the models on this machine" : "your models"} can see images.{" "}
				<Link to="/models" className={link}>
					Add one that can
				</Link>
			</>
		);
	} else if (tokens > room) {
		trouble = (
			<>
				This is about {short(tokens)} tokens, and {chosen ? chosen.label : "your largest model"} takes{" "}
				{short(room)}.{" "}
				{larger ? (
					<Button small onPress={() => props.onModel(larger.id)}>
						Use {larger.label}, which takes {short(larger.context)}
					</Button>
				) : (
					"Start a new conversation, or shorten this one."
				)}
			</>
		);
	}

	const ready = !blocked && !sending && !props.writing && (!!text.trim() || !!pictures.length);
	const send = async () => {
		if (!ready) return;
		setSending(true);
		try {
			await props.onSend(text, pictures);
			setText("");
			setPictures([]);
			sessionStorage.removeItem(key);
		} catch (error) {
			say(error instanceof Error ? error.message : String(error)); // the text is still in the box
		} finally {
			setSending(false);
		}
		if (!byTouch()) box.current?.focus();
	};
	const add = async (files: File[]) => {
		const free = maxImages - pictures.length;
		if (files.length > free) say(`At most ${maxImages} images at once.`);
		for (const file of files.slice(0, Math.max(0, free))) {
			try {
				const picture = await readPicture(file);
				setPictures((before) => [...before, picture]);
			} catch (error) {
				say(error instanceof Error ? error.message : String(error));
			}
		}
	};

	return (
		<section
			className={cn(
				"grid gap-1 rounded-xl border border-input bg-background p-2 shadow-sm transition-colors focus-within:border-foreground/40 dark:bg-card",
				over && "border-ring border-dashed bg-muted",
			)}
			aria-label="Your message"
			onDragOver={(event) => {
				if (!event.dataTransfer.types.includes("Files")) return;
				event.preventDefault();
				setOver(true);
			}}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
			}}
			onDrop={(event) => {
				event.preventDefault();
				setOver(false);
				const files = picturesIn(event.dataTransfer);
				if (files.length) void add(files);
				else say("Only images can be added here.");
			}}
		>
			{pictures.length > 0 && (
				<ul className="flex flex-wrap gap-2 p-1">
					{pictures.map((picture, i) => (
						<li key={picture.id} className="relative">
							<img
								src={`data:${picture.mime};base64,${picture.data}`}
								alt={`${i + 1} to send`}
								className="h-20 max-w-40 rounded-md border object-cover"
							/>
							<IconButton
								small
								className="absolute top-1 right-1 size-6 bg-background/90 pointer-coarse:min-h-8 pointer-coarse:min-w-8"
								label={`Remove image ${i + 1}`}
								onPress={() => setPictures((before) => before.filter((one) => one !== picture))}
							>
								<XIcon className="size-3.5" />
							</IconButton>
						</li>
					))}
				</ul>
			)}
			<textarea
				ref={box}
				rows={1}
				className="max-h-[40vh] w-full resize-none bg-transparent px-2 pt-1.5 pb-2 text-base/relaxed outline-none placeholder:text-muted-foreground md:text-[0.9375rem]/relaxed"
				value={text}
				aria-label="Message"
				placeholder={over ? "Drop the image here" : props.tokens ? "Reply" : "Ask anything"}
				onChange={(event) => setText(event.target.value)}
				onPaste={(event) => {
					const files = picturesIn(event.clipboardData);
					if (!files.length) return;
					event.preventDefault();
					void add(files);
				}}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) return;
					if (event.key === "Enter" && !event.shiftKey && !byTouch()) {
						event.preventDefault();
						void send();
					} else if (event.key === "ArrowUp" && !text && props.onEditLast) {
						event.preventDefault();
						props.onEditLast();
					}
				}}
			/>
			{trouble && (
				<p className="flex flex-wrap items-center gap-2 px-2 pb-1.5 text-attention" role="status">
					{trouble}
				</p>
			)}
			<div className="flex items-center gap-1.5">
				<ModelMenu
					label="Model"
					usable={{ ...props.usable, list: within }}
					first={[
						{
							id: "auto",
							label: "Auto",
							note: props.private
								? "The best one on this machine for each message"
								: "The right one for each message",
						},
					]}
					value={chosen?.id ?? "auto"}
					onChoose={props.onModel}
					button={
						<Button
							small
							look="bare"
							className="min-w-0 shrink"
							aria-label={`Model: ${chosen?.label ?? "Auto"}`}
						>
							<span className="truncate">{chosen?.label ?? "Auto"}</span>
							<ChevronDownIcon className="text-muted-foreground" aria-hidden />
						</Button>
					}
				/>
				<Switch on={props.private} onChange={props.onPrivate} className="shrink-0 text-muted-foreground">
					<span className="max-sm:hidden">Keep this on my machine</span>
					<span className="sm:hidden">On my machine</span>
				</Switch>
				<span className="flex-1" />
				{sees.length > 0 && (
					<FileTrigger
						acceptedFileTypes={[...imageTypes]}
						allowsMultiple
						onSelect={(files) => files && void add([...files])}
					>
						<IconButton label="Add images">
							<ImagePlusIcon />
						</IconButton>
					</FileTrigger>
				)}
				{props.writing ? (
					<IconButton label="Stop" look="main" onPress={props.onStop}>
						<SquareIcon className="size-3.5 fill-current" />
					</IconButton>
				) : (
					<IconButton label="Send" look="main" isDisabled={!ready} onPress={() => void send()}>
						<ArrowUpIcon />
					</IconButton>
				)}
			</div>
		</section>
	);
}

/** What Auto has to choose from, in a sentence. */
export function choices(list: Model[]): string {
	if (!list.length) return "";
	const here = list.filter((model) => model.local).length;
	const all = `${count(list.length)} ${list.length === 1 ? "model" : "models"}`;
	return here === list.length
		? `Auto chooses from ${all}, on this machine.`
		: here
			? `Auto chooses from ${all}. ${count(here)} ${here === 1 ? "runs" : "run"} on this machine.`
			: `Auto chooses from ${all}.`;
}
