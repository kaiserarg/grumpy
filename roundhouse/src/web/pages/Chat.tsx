import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Composer, choices } from "../chat/Composer.tsx";
import { type Usable, useGrowth, useModels } from "../chat/data.ts";
import { NoModels, Thread } from "../chat/Thread.tsx";
import { api, read } from "../lib/data.ts";
import { Bar, Problem } from "../ui/index.tsx";

/** The list of conversations is in the sidebar. */
export default function Chat() {
	const id = useParams()["*"]?.split("/")[0] || null;
	const models = useModels();
	const page = useRef<HTMLElement>(null);
	useGrowth();
	useKeyboardRoom(page);
	return (
		<main ref={page} className="flex h-full flex-col overflow-hidden pb-(--keyboard,0px)">
			{id ? (
				<Thread key={id} id={id} usable={models.usable} />
			) : (
				<New
					usable={models.usable}
					state={models.error ? "error" : models.data ? "ready" : "loading"}
					error={models.error}
					onRetry={() => void models.refetch()}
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
}) {
	const [model, setModel] = useState("auto");
	const [stays, setStays] = useState(false);
	const navigate = useNavigate();
	const { list, providers } = props.usable;
	const awake = list.filter((one) => providers.get(one.provider)?.health !== "down");
	return (
		<>
			<title>Chat · Roundhouse</title>
			<Bar title="Chat" />
			{/* A little above the middle, where the eye starts. */}
			<div className="grid min-h-0 flex-1 grid-rows-[2fr_auto_3fr] overflow-y-auto px-4">
				<div className="row-start-2 mx-auto grid w-full max-w-3xl gap-3 py-6">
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
							<p className="px-1 text-muted-foreground">
								{choices(awake.filter((one) => !stays || one.local))}
							</p>
						</>
					)}
				</div>
			</div>
		</>
	);
}
