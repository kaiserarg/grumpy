import { cn } from "cn";
import { ChevronRightIcon, MessageSquarePlusIcon } from "lucide-react";
import { Fragment, memo, useMemo, useState } from "react";
import type { DiffFile, Task } from "../../../shared/board.ts";
import { count } from "../../lib/words.ts";
import { Button, Choice, Empty, Field, IconButton, Loading, Problem } from "../../ui/index.tsx";
import { fileDiff, useDiff } from "./data.ts";
import { hunks, type Line, pairs } from "./patch.ts";

/** About a line, or about the whole file when `line` is null. */
export type Remark = { path: string; line: number | null; code: string; text: string };

/** Longer files start folded: a reviewer opens what they came for. */
const long = 400;
const names = { added: "new", changed: "", deleted: "deleted", renamed: "renamed" };

function Text({ line }: { line: Line }) {
	if (!line.differs || line.differs[0] === line.differs[1]) return line.text || "\n";
	const [from, to] = line.differs;
	return (
		<>
			{line.text.slice(0, from)}
			<mark className={cn("rounded-[2px] text-inherit", line.kind === "add" ? "bg-done/30" : "bg-failed/25")}>
				{line.text.slice(from, to)}
			</mark>
			{line.text.slice(to)}
		</>
	);
}

type OnLine = (line: Line) => void;
const numbers = "select-none pr-2.5 flex items-start justify-end text-muted-foreground text-xs/[1.615]";
/** A line's number. Clicking it writes a remark; by keyboard, the file's own button does that. */
function Mark(props: { line: Line | null; side: "old" | "now"; onLine?: OnLine; className?: string }) {
	const { line, onLine } = props;
	const number = line?.[props.side] ?? "";
	const look = cn(numbers, props.className);
	if (!onLine || !line || number === "") return <span className={look}>{number}</span>;
	return (
		<button
			type="button"
			tabIndex={-1}
			className={cn(look, "cursor-pointer hover:bg-foreground hover:text-background")}
			title="Comment on this line"
			onClick={() => onLine(line)}
		>
			{number}
		</button>
	);
}

const tints = { add: "bg-done/10", cut: "bg-failed/10", same: "" };
const Code = ({ line }: { line: Line }) => (
	<code className="wrap-anywhere whitespace-pre-wrap pr-3 pl-[2ch] -indent-[2ch] text-[1em] [font-variant-ligatures:none] [tab-size:2]">
		<span className="inline-block w-[2ch] select-none indent-0">
			{{ add: "+", cut: "−", same: " " }[line.kind]}
		</span>
		<Text line={line} />
	</code>
);
/** One side of a line that is shown side by side. */
const Half = ({ line, side, onLine }: { line: Line | null; side: "old" | "now"; onLine?: OnLine }) => (
	<div
		className={cn(
			"grid min-w-0 grid-cols-[2.75rem_minmax(0,1fr)] @max-xl:grid-cols-[2rem_minmax(0,1fr)]",
			side === "now" && "border-l",
			line ? tints[line.kind] : "bg-muted/60",
		)}
	>
		<Mark line={line} side={side} onLine={onLine} />
		{line && <Code line={line} />}
	</div>
);

/** A patch, without the frame of a file. Also used for the small edits in the transcript. */
export const Patch = memo(function Patch(props: {
	patch: string;
	split?: boolean;
	onLine?: OnLine;
	/** What to put under a line. */
	under?: (line: Line) => React.ReactNode;
}) {
	const parts = useMemo(() => hunks(props.patch), [props.patch]);
	const { onLine, under } = props;
	return (
		<div className="@container font-mono text-[0.78125rem]/[1.55]">
			{parts.map((hunk, index) => (
				<Fragment key={index}>
					{(index > 0 || hunk.title) && (
						<div
							className={cn(
								"min-h-3 truncate bg-muted/60 py-1 pr-3 text-muted-foreground text-xs",
								props.split ? "pl-15 @max-xl:pl-12" : "pl-26 @max-xl:pl-13",
							)}
						>
							{hunk.title || " "}
						</div>
					)}
					{props.split
						? pairs(hunk.lines).map(([left, right], at) => (
								<Fragment key={at}>
									<div className="grid grid-cols-2">
										<Half line={left} side="old" onLine={onLine} />
										<Half line={right} side="now" onLine={onLine} />
									</div>
									{left && left !== right && under?.(left)}
									{right && under?.(right)}
								</Fragment>
							))
						: hunk.lines.map((line, at) => (
								<Fragment key={at}>
									{/* Without room there is one number: the new one, or the old one of a line that went. */}
									<div
										className={cn(
											"grid grid-cols-[2.75rem_2.75rem_minmax(0,1fr)] @max-xl:grid-cols-[2.25rem_minmax(0,1fr)]",
											tints[line.kind],
										)}
									>
										<Mark
											line={line}
											side="old"
											onLine={onLine}
											className={line.kind === "cut" ? "" : "@max-xl:hidden"}
										/>
										<Mark
											line={line}
											side="now"
											onLine={onLine}
											className={line.kind === "cut" ? "@max-xl:hidden" : ""}
										/>
										<Code line={line} />
									</div>
									{under?.(line)}
								</Fragment>
							))}
				</Fragment>
			))}
		</div>
	);
});

const sameLine = (remark: Pick<Remark, "line" | "code">, line: Line) =>
	remark.line === (line.now ?? line.old) && remark.code === line.text;

function Write({
	about,
	onSend,
	onClose,
}: {
	about: string;
	onSend: (text: string) => void;
	onClose: () => void;
}) {
	const [text, setText] = useState("");
	return (
		<form
			className="grid max-w-xl gap-2.5"
			onSubmit={(event) => {
				event.preventDefault();
				if (text.trim()) onSend(text.trim());
			}}
		>
			<Field label={`About ${about}`} rows={3} value={text} onChange={setText} autoFocus />
			<div className="flex gap-2">
				<Button small look="main" type="submit" isDisabled={!text.trim()}>
					Add comment
				</Button>
				<Button small onPress={onClose}>
					Cancel
				</Button>
			</div>
		</form>
	);
}

const pad = "py-2.5 pl-9.5 pr-4 text-muted-foreground";
const under = "grid gap-2.5 border-y bg-background px-4 py-3 font-sans text-sm @xl:pl-13";

function File(props: {
	task: number;
	file: DiffFile;
	split: boolean;
	remarks: Remark[];
	onRemark?: (remark: Remark) => void;
}) {
	const { file } = props;
	const [open, setOpen] = useState(file.patch !== null && file.added + file.removed <= long);
	const [fetched, setFetched] = useState<string | null>(null);
	const [error, setError] = useState<unknown>(null);
	const [writing, setWriting] = useState<Line | "file" | null>(null);
	const patch = file.patch ?? fetched;
	const toggle = () => {
		setOpen(!open);
		if (!open && patch === null && !file.binary) {
			setError(null);
			fileDiff(props.task, file.path).then(({ files }) => setFetched(files[0]?.patch ?? ""), setError);
		}
	};
	const add = (line: Line | null) => (text: string) => {
		props.onRemark?.({
			path: file.path,
			line: line ? (line.now ?? line.old) : null,
			code: line?.text ?? "",
			text,
		});
		setWriting(null);
	};
	const notes = (some: Remark[]) =>
		some.map((remark) => (
			<p
				key={remark.text}
				data-slot="remark"
				className="wrap-anywhere w-fit max-w-[78ch] whitespace-pre-wrap rounded-lg bg-muted px-3 py-2"
			>
				{remark.text}
			</p>
		));
	const underLine = (line: Line) => {
		const here = props.remarks.filter((remark) => remark.line !== null && sameLine(remark, line));
		const open = writing === line;
		if (!here.length && !open) return null;
		return (
			<div className={under}>
				{notes(here)}
				{open && (
					<Write about={`line ${line.now ?? line.old}`} onSend={add(line)} onClose={() => setWriting(null)} />
				)}
			</div>
		);
	};
	const slash = file.path.lastIndexOf("/") + 1;
	const whole = props.remarks.filter((remark) => remark.line === null);
	return (
		<section id={`file-${file.path}`} aria-label={file.path} className="border-b">
			<header
				className={cn(
					"sticky top-0 z-10 flex min-h-9 items-center gap-3 bg-muted pr-2",
					(open || writing === "file" || whole.length > 0) && "border-b",
				)}
			>
				<button
					type="button"
					className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 pl-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-10"
					aria-expanded={open}
					onClick={toggle}
				>
					<ChevronRightIcon
						className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
						aria-hidden
					/>
					<span className="wrap-anywhere font-mono text-[0.8125rem]">
						<span className="text-muted-foreground">{file.path.slice(0, slash)}</span>
						<strong className="font-semibold">{file.path.slice(slash)}</strong>
					</span>
				</button>
				<span className="wrap-anywhere text-muted-foreground text-xs">
					{file.from ? `was ${file.from}` : names[file.status]}
				</span>
				<Counts file={file} />
				{props.onRemark && (
					<IconButton label={`Comment on ${file.path}`} small onPress={() => setWriting("file")}>
						<MessageSquarePlusIcon />
					</IconButton>
				)}
			</header>
			{(writing === "file" || whole.length > 0) && (
				<div className={cn(under, "border-t-0")}>
					{notes(whole)}
					{writing === "file" && (
						<Write about="this file" onSend={add(null)} onClose={() => setWriting(null)} />
					)}
				</div>
			)}
			{open &&
				(file.binary ? (
					<p className={pad}>Not a text file.</p>
				) : error ? (
					<div className="p-4">
						<Problem error={error} />
					</div>
				) : patch === null ? (
					<p className={pad}>Reading it</p>
				) : patch === "" ? (
					<p className={pad}>{file.from ? "Only its name changed." : "An empty file."}</p>
				) : (
					<Patch patch={patch} split={props.split} onLine={props.onRemark && setWriting} under={underLine} />
				))}
		</section>
	);
}

export const Counts = ({ file }: { file: Pick<DiffFile, "added" | "removed"> }) => (
	<span className="inline-flex shrink-0 gap-2 text-xs/5">
		{file.added > 0 && (
			<span className="text-done">
				<span className="sr-only">Lines added: </span>+{count(file.added)}
			</span>
		)}
		{file.removed > 0 && (
			<span className="text-failed">
				<span className="sr-only">Lines removed: </span>−{count(file.removed)}
			</span>
		)}
	</span>
);

export function Changes(props: {
	task: Task;
	target: string;
	remarks: Remark[];
	/** Left out when nobody could read a remark any more. */
	onRemark?: (remark: Remark) => void;
}) {
	const { task } = props;
	const diff = useDiff(task.id);
	const [view, setView] = useState<"one" | "split">("one");
	const { files } = diff.data ?? {};
	if (diff.error || !files?.length) {
		return (
			<div className="p-4">
				{diff.error ? (
					<Problem error={diff.error} retry={diff.refetch} />
				) : files ? (
					<Empty>{task.run ? "No file has changed yet." : "Nothing has changed."}</Empty>
				) : (
					<Loading>Reading the changes…</Loading>
				)}
			</div>
		);
	}
	const total = files.reduce(
		(sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }),
		{ added: 0, removed: 0 },
	);
	return (
		<div className="relative @4xl:h-full @4xl:overflow-y-auto">
			<div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b px-4 py-1.5">
				<p className="flex flex-wrap items-baseline gap-x-2">
					<span>
						<strong className="font-medium">
							{files.length === 1 ? "1 file" : `${count(files.length)} files`}
						</strong>{" "}
						{task.landedSha ? "changed" : `against ${props.target}`}
					</span>
					<Counts file={total} />
				</p>
				<Choice
					label="How to show changes"
					value={view}
					onChange={setView}
					options={[
						{ id: "one", label: "One column" },
						{ id: "split", label: "Side by side" },
					]}
				/>
			</div>
			{files.length > 1 && (
				<ul className="max-h-60 overflow-y-auto border-b py-1.5" aria-label="Files">
					{files.map((file) => (
						<li key={file.path}>
							<a
								href={`#file-${encodeURIComponent(file.path)}`}
								className="flex min-h-7 items-center gap-3 px-4 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-10"
							>
								<span className="min-w-0 truncate font-mono text-[0.8125rem]" title={file.path}>
									{file.path}
								</span>
								<span className="mr-auto shrink-0 text-muted-foreground text-xs">{names[file.status]}</span>
								<Counts file={file} />
							</a>
						</li>
					))}
				</ul>
			)}
			{files.map((file) => (
				<File
					key={file.path}
					task={task.id}
					file={file}
					split={view === "split"}
					remarks={props.remarks.filter((remark) => remark.path === file.path)}
					onRemark={props.onRemark}
				/>
			))}
		</div>
	);
}

/** What an agent gets to read. */
export const inWords = (remarks: Remark[]) =>
	remarks
		.map(({ path, line, code, text }) =>
			line === null ? `${path}: ${text}` : `${path}, line ${line}: \`${code.trim()}\`\n${text}`,
		)
		.join("\n\n");
