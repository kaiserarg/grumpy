import { CaretDown, CaretRight, ChatText } from "@phosphor-icons/react";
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
			<mark>{line.text.slice(from, to)}</mark>
			{line.text.slice(to)}
		</>
	);
}

type OnLine = (line: Line) => void;
/** A line's number. Clicking it writes a remark; by keyboard, the file's own button does that. */
function Mark({ line, side, onLine }: { line: Line | null; side: "old" | "now"; onLine?: OnLine }) {
	const number = line?.[side] ?? "";
	if (!onLine || !line || number === "") return <span className="n">{number}</span>;
	return (
		<button
			type="button"
			tabIndex={-1}
			className="n"
			title="Comment on this line"
			onClick={() => onLine(line)}
		>
			{number}
		</button>
	);
}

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
		<div className={`task-patch ${props.split ? "split" : ""}`}>
			{parts.map((hunk, index) => (
				<Fragment key={index}>
					{(index > 0 || hunk.title) && <div className="hunk">{hunk.title || " "}</div>}
					{props.split
						? pairs(hunk.lines).map(([left, right], at) => (
								<Fragment key={at}>
									<div className="row">
										<Mark line={left} side="old" onLine={onLine} />
										<code className={left ? left.kind : "none"}>{left && <Text line={left} />}</code>
										<Mark line={right} side="now" onLine={onLine} />
										<code className={right ? right.kind : "none"}>{right && <Text line={right} />}</code>
									</div>
									{left && left !== right && under?.(left)}
									{right && under?.(right)}
								</Fragment>
							))
						: hunk.lines.map((line, at) => (
								<Fragment key={at}>
									<div className={`row ${line.kind}`}>
										<Mark line={line} side="old" onLine={onLine} />
										<Mark line={line} side="now" onLine={onLine} />
										<code className={line.kind}>
											<span className="sign">{{ add: "+", cut: "−", same: " " }[line.kind]}</span>
											<Text line={line} />
										</code>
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
			className="write"
			onSubmit={(event) => {
				event.preventDefault();
				if (text.trim()) onSend(text.trim());
			}}
		>
			<Field label={`About ${about}`} rows={3} value={text} onChange={setText} autoFocus />
			<div>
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
			<p className="remark" key={remark.text}>
				{remark.text}
			</p>
		));
	const under = (line: Line) => {
		const here = props.remarks.filter((remark) => remark.line !== null && sameLine(remark, line));
		const open = writing === line;
		if (!here.length && !open) return null;
		return (
			<div className="under">
				{notes(here)}
				{open && (
					<Write about={`line ${line.now ?? line.old}`} onSend={add(line)} onClose={() => setWriting(null)} />
				)}
			</div>
		);
	};
	const slash = file.path.lastIndexOf("/") + 1;
	const Caret = open ? CaretDown : CaretRight;
	return (
		<section className="file" id={`file-${file.path}`} aria-label={file.path}>
			<header>
				<button type="button" className="fold" aria-expanded={open} onClick={toggle}>
					<Caret size={14} aria-hidden />
					<span className="path mono">
						<span className="quiet">{file.path.slice(0, slash)}</span>
						<strong>{file.path.slice(slash)}</strong>
					</span>
				</button>
				<span className="quiet">{file.from ? `was ${file.from}` : names[file.status]}</span>
				<Counts file={file} />
				{props.onRemark && (
					<IconButton label={`Comment on ${file.path}`} small onPress={() => setWriting("file")}>
						<ChatText size={18} />
					</IconButton>
				)}
			</header>
			{writing === "file" && (
				<div className="under">
					<Write about="this file" onSend={add(null)} onClose={() => setWriting(null)} />
				</div>
			)}
			{notes(props.remarks.filter((remark) => remark.line === null))}
			{open &&
				(file.binary ? (
					<p className="quiet pad">Not a text file.</p>
				) : error ? (
					<Problem error={error} />
				) : patch === null ? (
					<p className="quiet pad">Reading it</p>
				) : patch === "" ? (
					<p className="quiet pad">{file.from ? "Only its name changed." : "An empty file."}</p>
				) : (
					<Patch patch={patch} split={props.split} onLine={props.onRemark && setWriting} under={under} />
				))}
		</section>
	);
}

const Counts = ({ file }: { file: Pick<DiffFile, "added" | "removed"> }) => (
	<span className="counts dense">
		{file.added > 0 && (
			<span className="add">
				<span className="sr">Lines added: </span>+{count(file.added)}
			</span>
		)}
		{file.removed > 0 && (
			<span className="cut">
				<span className="sr">Lines removed: </span>−{count(file.removed)}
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
	if (diff.error) return <Problem error={diff.error} retry={diff.refetch} />;
	if (!diff.data) return <Loading>Reading the changes…</Loading>;
	const { files } = diff.data;
	if (!files.length) {
		return <Empty>{task.run ? "No file has changed yet." : "Nothing has changed."}</Empty>;
	}
	const total = files.reduce(
		(sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }),
		{ added: 0, removed: 0 },
	);
	return (
		<div className="task-changes">
			<div className="bar">
				<p>
					<strong>{files.length === 1 ? "1 file" : `${count(files.length)} files`}</strong>{" "}
					{task.landedSha ? "changed" : `against ${props.target}`} <Counts file={total} />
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
				<ul className="files">
					{files.map((file) => (
						<li key={file.path}>
							<a href={`#file-${encodeURIComponent(file.path)}`} className="mono">
								{file.path}
							</a>
							<Counts file={file} />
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
