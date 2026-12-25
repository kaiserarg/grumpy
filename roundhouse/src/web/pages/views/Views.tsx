import { cn } from "cn";
import { ChevronDownIcon, EllipsisIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { Id, ListedProject, Piece, Stands } from "../../../shared/memory.ts";
import { asMarkdown, hasChanged, type ListedView, type View } from "../../../shared/views.ts";
import { useModels } from "../../chat/data.ts";
import { ModelMenu } from "../../chat/ModelMenu.tsx";
import { api, read, useLive } from "../../lib/data.ts";
import { ago } from "../../lib/words.ts";
import { Button, Empty, Field, IconButton, Lamp, Loading, Menu, Problem, say } from "../../ui/index.tsx";
import { Details } from "../memory/Details.tsx";
import { useAct } from "../memory/Dialogs.tsx";
import { Written } from "./Written.tsx";

type Props = { project: ListedProject; viewId: string | undefined };

/** Pages a model wrote from the memory: ask for one, read it, keep it. */
export function Views({ project, viewId }: Props) {
	return viewId ? <One key={viewId} project={project} id={viewId} /> : <All project={project} />;
}

const Column = ({ children }: { children: ReactNode }) => (
	<div className="relative min-h-0 flex-1 overflow-y-auto">
		<div className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-9 px-4 pt-6 pb-16 md:px-8">
			{children}
		</div>
	</div>
);

function All({ project }: { project: ListedProject }) {
	const param = { project: project.id };
	const views = useLive(
		["views", project.id],
		["views", "memory"],
		() => read(api.views[":project"].$get({ param })) as Promise<ListedView[]>,
	);
	const saved = views.data?.filter((view) => view.saved) ?? [];
	const recent = views.data?.filter((view) => !view.saved) ?? [];
	return (
		<Column>
			<Ask project={project} />
			{views.error ? (
				<Problem error={views.error} retry={() => views.refetch()} />
			) : !views.data ? (
				<Loading />
			) : saved.length + recent.length === 0 ? (
				<Empty>
					Pages you save are kept here. Each one remembers which facts it came from, and says so when one of
					them changes.
				</Empty>
			) : (
				<>
					{saved.length > 0 && <Shelf title="Saved" project={project.id} views={saved} />}
					{recent.length > 0 && (
						<Shelf
							title="Not saved"
							note="These are deleted after a day."
							project={project.id}
							views={recent}
						/>
					)}
				</>
			)}
		</Column>
	);
}

function Shelf(props: { title: string; note?: string; project: string; views: ListedView[] }) {
	return (
		<section className="grid grid-cols-[minmax(0,1fr)] gap-2">
			<h2 className="font-semibold">
				{props.title}
				{props.note && <span className="ml-2 font-normal text-muted-foreground">{props.note}</span>}
			</h2>
			<ul className="divide-y border-y" aria-label={props.title}>
				{props.views.map((view) => (
					<li key={view.id}>
						<Link
							to={`/memory/${props.project}/views/${view.id}`}
							className="grid gap-x-4 gap-y-0.5 px-1 py-2.5 hover:bg-muted/50 sm:grid-cols-[minmax(0,1fr)_auto]"
						>
							<span className="font-medium">{view.title}</span>
							<span className="text-muted-foreground sm:text-right">
								{view.writing ? (
									<Lamp state="work">Writing</Lamp>
								) : view.changed > 0 ? (
									<Lamp state="look">
										{view.changed === 1 ? "1 fact has changed" : `${view.changed} facts have changed`}
									</Lamp>
								) : (
									view.madeAt && ago(view.madeAt)
								)}
							</span>
							{view.title !== view.question && (
								<span className="truncate text-muted-foreground sm:col-span-2">{view.question}</span>
							)}
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}

function Ask({ project }: { project: ListedProject }) {
	const [question, setQuestion] = useState("");
	const [model, setModel] = useState("auto");
	const { usable } = useModels();
	const { busy, error, act } = useAct();
	const navigate = useNavigate();
	const chosen = usable.list.find((one) => one.id === model);
	const send = () => {
		if (!question.trim() || busy) return;
		void act(async () => {
			const { id } = await read(
				api.views[":project"].$post({ param: { project: project.id }, json: { question, model } }),
			);
			navigate(`/memory/${project.id}/views/${id}`);
		});
	};
	return (
		<form
			className="grid grid-cols-[minmax(0,1fr)] gap-2"
			onSubmit={(event) => {
				event.preventDefault();
				send();
			}}
		>
			<Field
				label={`Ask what is known about ${project.name}`}
				placeholder="What have we decided so far, and why?"
				rows={2}
				value={question}
				onChange={setQuestion}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
					event.preventDefault();
					send();
				}}
				autoFocus={matchMedia("(pointer: fine)").matches}
			/>
			<div className="flex items-center justify-between gap-2">
				<ModelMenu
					label="Model"
					usable={usable}
					first={[{ id: "auto", label: "Auto", note: "The right one for the question" }]}
					value={chosen?.id ?? "auto"}
					onChoose={setModel}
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
				<Button look="main" type="submit" isDisabled={busy || !question.trim()}>
					Write a page
				</Button>
			</div>
			{error !== null && <Problem error={error} />}
		</form>
	);
}

function One({ project, id }: { project: ListedProject; id: string }) {
	const param = { project: project.id, view: id };
	const view = useLive(
		["views", project.id, id],
		["views", "memory"],
		() => read(api.views[":project"][":view"].$get({ param })) as Promise<View | null>,
	);
	const [search] = useSearchParams();
	const navigate = useNavigate();
	const { busy, error, act } = useAct();
	const home = `/memory/${project.id}/views`;
	const here = `${home}/${id}`;
	const chosen = search.get("piece");
	const back = (
		<Link to={home} className="w-fit text-muted-foreground underline-offset-3 hover:underline">
			All views
		</Link>
	);

	if (!view.data)
		return (
			<Column>
				{view.data === null ? (
					<Empty action={back}>That view was deleted. The facts it came from are still here.</Empty>
				) : view.error ? (
					<>
						{back}
						<Problem error={view.error} retry={() => view.refetch()} />
					</>
				) : (
					<Loading />
				)}
			</Column>
		);
	const { writing, saved, facts, fresh, madeAt, writtenBy } = view.data;
	const routes = api.views[":project"][":view"];
	const rewrite = () => act(async () => void (await read(routes.refresh.$post({ param }))));
	const changed = facts.filter(hasChanged).length;
	const news = [
		changed > 0 &&
			(changed === 1
				? "A fact under this page has changed."
				: `${changed} facts under this page have changed.`),
		fresh.length > 0 &&
			(fresh.length === 1
				? "Something new was learned about it."
				: `${fresh.length} new things were learned about it.`),
	].filter(Boolean);

	return (
		<div className="@container min-h-0 flex-1">
			<div className="flex h-full @4xl:flex-row flex-col">
				<Column>
					<article className="grid grid-cols-[minmax(0,1fr)] gap-5" aria-busy={writing}>
						<header className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
							<div className="flex flex-wrap items-center justify-between gap-2">
								{back}
								<div className="flex items-center gap-2">
									{writing ? (
										<>
											<Lamp state="work">Writing</Lamp>
											<Button
												small
												onPress={() => act(async () => void (await read(routes.stop.$post({ param }))))}
											>
												Stop
											</Button>
										</>
									) : (
										<>
											{madeAt && news.length === 0 && (
												<Button small isDisabled={busy} onPress={rewrite}>
													Write it again
												</Button>
											)}
											{madeAt && !saved && (
												<Button
													small
													look="main"
													isDisabled={busy}
													onPress={() =>
														act(async () => {
															await read(routes.save.$post({ param }));
															await view.refetch();
															say("Saved. It says so when a fact under it changes.");
														})
													}
												>
													Save
												</Button>
											)}
											<Menu
												button={
													<IconButton small label="More">
														<EllipsisIcon />
													</IconButton>
												}
												items={[
													{
														id: "copy",
														label: "Copy as Markdown",
														note: "The text, with its facts under it.",
														disabled: !madeAt,
														onAction: () => void copy(view.data),
													},
													{
														id: "delete",
														label: "Delete",
														note: "Only this page. The facts stay.",
														danger: true,
														onAction: () =>
															act(async () => {
																await read(routes.$delete({ param }));
																say("Deleted.");
																navigate(home);
															}),
													},
												]}
											/>
										</>
									)}
								</div>
							</div>
							<h2 className="mt-2 text-balance font-semibold text-xl/snug">{view.data.title}</h2>
							<p className="text-muted-foreground">
								{view.data.title !== view.data.question && (
									<>
										You asked: {view.data.question}
										<br />
									</>
								)}
								{!writing && madeAt && (
									<>
										Written {ago(madeAt)}
										{writtenBy && ` by ${writtenBy}`}, from {facts.length}{" "}
										{facts.length === 1 ? "fact" : "facts"}
									</>
								)}
							</p>
						</header>
						{error !== null && <Problem error={error} />}
						{view.data.error && <Problem error={view.data.error} retry={rewrite} />}
						{!writing && news.length > 0 && (
							<div
								role="status"
								className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-attention/50 px-3 py-2"
							>
								<Lamp state="look">{news.join(" ")}</Lamp>
								<Button small isDisabled={busy} onPress={rewrite}>
									Bring it up to date
								</Button>
							</div>
						)}
						{writing && !view.data.body && <Loading>Reading what is known.</Loading>}
						<Written view={view.data} here={here} chosen={chosen} />
					</article>
				</Column>
				{chosen && <Beside project={project} id={chosen} here={here} />}
			</div>
		</div>
	);
}

async function copy(view: View | null | undefined) {
	if (!view) return;
	await navigator.clipboard.writeText(asMarkdown(view)).then(
		() => say("Copied."),
		() => say("The browser didn't allow copying."),
	);
}

/** The fact itself, beside the page. What is wrong is put right there, never in the page. */
function Beside({ project, id, here }: { project: ListedProject; id: Id; here: string }) {
	const param = { project: project.id };
	const navigate = useNavigate();
	const pieces = useLive(
		["memory", project.id, "pieces"],
		["memory"],
		() => read(api.memory[":project"].pieces.$get({ param })) as Promise<Piece[]>,
	);
	const stands = useLive(
		["memory", project.id, "stands", "now"],
		["memory"],
		() => read(api.memory[":project"].stands.$get({ param, query: {} })) as Promise<Stands>,
	);
	const all = useMemo(() => new Map((pieces.data ?? []).map((piece) => [piece.id, piece])), [pieces.data]);
	const piece = all.get(id);
	const to = (piece: Id) => `${here}?piece=${piece}`;
	const problem = pieces.error ?? stands.error;
	if (!piece || !stands.data)
		return (
			<aside
				aria-label="The chosen piece"
				className={cn("@4xl:w-104 shrink-0 @4xl:border-t-0 border-t @4xl:border-l p-4")}
			>
				{problem ? (
					<Problem error={problem} />
				) : pieces.data && !piece ? (
					"That piece isn't in this project's memory."
				) : (
					<Loading />
				)}
			</aside>
		);
	return (
		<Details
			key={id}
			project={project.id}
			path={project.path}
			piece={piece}
			pieces={all}
			stands={stands.data}
			at={null}
			to={to}
			close={here}
			toNow={() => {}}
			changed={() => Promise.all([pieces.refetch(), stands.refetch()])}
			show={(next) => navigate(to(next))}
		/>
	);
}
