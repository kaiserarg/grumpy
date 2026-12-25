import { ArrowClockwise, CaretDown, Check, Copy, ThumbsDown, ThumbsUp } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { memo, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import type { ChatMessage } from "../../shared/chat.ts";
import { modeNames } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
import { api, read } from "../lib/data.ts";
import { KindOf } from "../lib/KindOf.tsx";
import { count, duration, moneyOf } from "../lib/words.ts";
import { Button, IconButton, Lamp, Loading, Problem, say } from "../ui/index.tsx";
import { roomFor } from "./Composer.tsx";
import type { Usable } from "./data.ts";
import { copy, Markdown } from "./Markdown.tsx";
import { ModelMenu } from "./ModelMenu.tsx";

export type Again = { model?: string; another?: boolean };

const costOf = (message: ChatMessage, model: Model | undefined) =>
	model?.local
		? "free"
		: !message.paid
			? "in your plan"
			: message.cost === null
				? null
				: message.unpriced && !message.cost
					? "cost unknown"
					: moneyOf({ cost: message.cost, unpriced: message.unpriced });

export const Answer = memo(function Answer(props: {
	conversation: string;
	message: ChatMessage;
	usable: Usable;
	/** Only the last answer can be tried again. */
	last: boolean;
	tokens: number;
	onAgain: (how: Again) => void;
	onSay: (text: string) => void;
}) {
	const { message, usable, onAgain } = props;
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const navigate = useNavigate();
	const model = usable.list.find((one) => one.id === message.model);
	const name = model?.label ?? message.model?.split("/").slice(1).join("/") ?? null;
	const writing = message.state === "writing";
	const larger =
		message.error?.code === "too_long" ? roomFor(usable.list, props.tokens, message.model) : undefined;
	const rate = (rating: 1 | -1) =>
		read(
			api.chat[":id"].messages[":message"].rating.$post({
				param: { id: props.conversation, message: String(message.id) },
				json: { rating: message.rating === rating ? 0 : rating },
			}),
		).catch((error: Error) => say(error.message));

	return (
		<div className="chat-answer">
			<h2 className="sr">Answer</h2>
			{message.text && <Markdown text={message.text} whole={!writing} />}
			{writing && (
				<p className="line">
					<Lamp state="work">
						{message.text
							? `${name ?? "A model"} is writing`
							: message.thinking
								? `${name ?? "A model"} is thinking, ${count(message.thinking)} words so far`
								: (message.waiting ?? (name ? `Waiting for ${name}` : "Choosing a model"))}
						{!message.text && <Since at={message.at} />}
					</Lamp>
				</p>
			)}
			{message.state === "stopped" && (
				<p className="line quiet">{message.error?.message ?? "You stopped this answer."}</p>
			)}
			{message.stop === "length" && (
				<p className="line">
					<span className="quiet">This is as long as {name ?? "the model"} writes at once.</span>
					{props.last && (
						<Button small onPress={() => props.onSay("Go on from where you stopped.")}>
							Go on
						</Button>
					)}
				</p>
			)}
			{message.stop === "refusal" && (
				<p className="line quiet">{name ?? "The model"} declined to answer this.</p>
			)}
			{message.state === "failed" && message.error && (
				<div className="failed">
					<Problem error={message.error.message} retry={props.last ? () => onAgain({}) : undefined} />
					{/* The hub's own words name the page when that is where it is put right. */}
					{message.error.message.includes("Models page") && (
						<Button small onPress={() => navigate("/models")}>
							Open Models
						</Button>
					)}
					{props.last && larger && (
						<Button small onPress={() => onAgain({ model: larger.id })}>
							Answer with {larger.label}, which has room for it
						</Button>
					)}
				</div>
			)}
			{!writing && (message.model || message.text) && (
				<div className="line under">
					{message.model && (
						<Button small look="bare" className="facts" aria-expanded={open} onPress={() => setOpen(!open)}>
							<span>{name}</span>
							{message.state === "done" && costOf(message, model) && <span>{costOf(message, model)}</span>}
							{message.ms !== null && <span>{duration(message.ms)}</span>}
							{model?.local && <span className="where">on this machine</span>}
							<CaretDown size={12} aria-hidden />
							<span className="sr">Why this model</span>
						</Button>
					)}
					<span className="gap" />
					{message.text && (
						<IconButton
							small
							label={copied ? "Copied" : "Copy answer"}
							onPress={async () => {
								if (!(await copy(message.text))) return say("The browser didn't allow copying.");
								setCopied(true);
								setTimeout(() => setCopied(false), 1600);
							}}
						>
							{copied ? <Check size={17} /> : <Copy size={17} />}
						</IconButton>
					)}
					{props.last && (
						<ModelMenu
							label="Try again"
							usable={usable}
							first={[
								{ id: "same", label: "Try again", note: "The same way as before" },
								...(usable.list.length > 1
									? [{ id: "another", label: "Another model", note: "Auto picks one that hasn't tried" }]
									: []),
							]}
							onChoose={(id) =>
								onAgain(id === "same" ? {} : id === "another" ? { another: true } : { model: id })
							}
							button={
								<IconButton small label="Try again">
									<ArrowClockwise size={17} />
								</IconButton>
							}
						/>
					)}
					{message.state === "done" && message.cost !== null && (
						<>
							<IconButton
								small
								label="Good answer"
								aria-pressed={message.rating === 1}
								onPress={() => void rate(1)}
							>
								<ThumbsUp size={17} weight={message.rating === 1 ? "fill" : "regular"} />
							</IconButton>
							<IconButton
								small
								label="Bad answer"
								aria-pressed={message.rating === -1}
								onPress={() => void rate(-1)}
							>
								<ThumbsDown size={17} weight={message.rating === -1 ? "fill" : "regular"} />
							</IconButton>
						</>
					)}
				</div>
			)}
			{open && <Behind conversation={props.conversation} message={message} usable={usable} />}
		</div>
	);
});

/** How long it has been, once that is worth knowing: a small machine can take a minute to read a question. */
function Since({ at }: { at: string }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	const seconds = Math.floor((now - Date.parse(at)) / 1000);
	if (seconds < 5) return null;
	return (
		<span className="since">
			{seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`}
		</span>
	);
}

/** Why this model, and what it took. */
function Behind(props: { conversation: string; message: ChatMessage; usable: Usable }) {
	const { id, state } = props.message;
	const { data, error, refetch } = useQuery({
		queryKey: ["chat", props.conversation, "behind", id, state],
		queryFn: () =>
			read(
				api.chat[":id"].messages[":message"].behind.$get({
					param: { id: props.conversation, message: String(id) },
				}),
			),
	});
	if (error) return <Problem error={error} retry={() => void refetch()} />;
	if (!data)
		return (
			<div className="chat-behind">
				<Loading />
			</div>
		);
	const { decision, tokens } = data;
	const label = (model: string) => props.usable.list.find((one) => one.id === model)?.label ?? model;
	const others = (decision?.considered ?? []).filter((one) => one.model !== decision?.chosen);
	const shown = others.slice(0, 5);
	return (
		<div className="chat-behind">
			{decision && (
				<p>
					{decision.why} {decision.because}
				</p>
			)}
			{data.note?.split("\n").map((line) => (
				<p key={line}>{line}</p>
			))}
			<dl>
				{decision && (
					<>
						<div>
							<dt>Kind of work</dt>
							<dd>
								<KindOf
									of={data.ledger !== null && state === "done" ? { ledger: data.ledger } : null}
									kind={data.kind ?? decision.kind}
									onChange={() => void refetch()}
								/>
							</dd>
						</div>
						<div>
							<dt>Mode</dt>
							<dd>{modeNames[decision.mode]}</dd>
						</div>
					</>
				)}
				{tokens && (
					<div>
						<dt>Tokens read</dt>
						<dd>
							{count(tokens.input)}
							{tokens.cached > 0 && `, ${count(tokens.cached)} from cache`}
						</dd>
					</div>
				)}
				{tokens && (
					<div>
						<dt>Tokens written</dt>
						<dd>{count(tokens.output)}</dd>
					</div>
				)}
				{data.firstMs !== null && (
					<div>
						<dt>First word after</dt>
						<dd>{duration(data.firstMs)}</dd>
					</div>
				)}
			</dl>
			{shown.length > 0 && (
				<div className="table-wrap">
					<table className="table">
						<thead>
							<tr>
								<th>Also considered</th>
								<th className="num">Score</th>
								<th>Why not</th>
							</tr>
						</thead>
						<tbody>
							{shown.map((one) => (
								<tr key={one.model}>
									<td>{label(one.model)}</td>
									<td className="num">{one.out ? "" : Math.round(one.score * 100)}</td>
									<td>{one.out ?? "Scored lower."}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{others.length > shown.length && (
				<p className="quiet">And {count(others.length - shown.length)} more.</p>
			)}
			{data.thinking && (
				<details>
					<summary>What it thought first</summary>
					<p className="thought">{data.thinking}</p>
				</details>
			)}
		</div>
	);
}
