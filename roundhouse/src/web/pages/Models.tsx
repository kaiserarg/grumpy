import { type ReactNode, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import type { Model, Provider } from "../../shared/model.ts";
import { Bar, Button, Loading, Problem, Tabs } from "../ui/index.tsx";
import { providerAt, type Tab, tabs, useModels, useWork } from "./models/data.ts";
import { AddressDialog, EditDialog, KeyDialog } from "./models/dialogs.tsx";
import { Engines, useEngines } from "./models/Engines.tsx";
import { Files, GetModel, OwnFile, useFiles } from "./models/Files.tsx";
import { ModelList } from "./models/ModelList.tsx";
import { Services } from "./models/Services.tsx";
import { Trouble } from "./models/Trouble.tsx";

type Open =
	| { type: "key"; provider: Provider }
	| { type: "address" }
	| { type: "edit"; model: Model }
	| { type: "get" }
	| { type: "own" };

const names: Record<Tab, string> = { models: "Models", services: "Services", machine: "On this machine" };

/** /models and /models/PROVIDER are the list, /models/services who offers them, /models/machine what runs here. */
export default function Models() {
	const { data, error, refetch } = useModels();
	const work = useWork();
	const files = useFiles();
	const engines = useEngines();
	const [open, setOpen] = useState<Open>();
	const navigate = useNavigate();
	const path = useParams()["*"] ?? "";
	const tab: Tab = path === "services" || path === "machine" ? path : "models";
	const only = tab === "models" ? providerAt(path) : "";
	const close = () => setOpen(undefined);
	const onKey = (provider: Provider) => setOpen({ type: "key", provider });

	if (data && only && !data.providers.some((one) => one.id === only))
		return <Navigate to="/models" replace />;

	const later = (one: { error: unknown; refetch: () => unknown }) =>
		one.error ? <Problem error={one.error} retry={() => void one.refetch()} /> : <Loading />;
	const panel = (inside: ReactNode) => (
		// relative holds hidden text, which would otherwise make the whole window scroll.
		<div className="relative h-full overflow-y-auto">
			<div className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-9 px-4 pt-5 pb-16 md:px-8">
				{inside}
			</div>
		</div>
	);
	const panels: Record<Tab, () => ReactNode> = {
		models: () =>
			data ? (
				<ModelList
					models={data.models}
					providers={data.providers}
					only={only}
					work={work.data}
					files={files.data?.files ?? []}
					engines={engines.data?.engines ?? []}
					recipes={engines.data?.recipes ?? []}
					onEdit={(model) => setOpen({ type: "edit", model })}
				/>
			) : (
				later({ error, refetch })
			),
		services: () => (data ? <Services {...data} onKey={onKey} /> : later({ error, refetch })),
		machine: () => (
			<>
				{files.data ? (
					<Files
						{...files.data}
						engines={engines.data?.engines}
						recipes={engines.data?.recipes ?? []}
						machines={engines.data?.machines ?? {}}
						onGet={() => setOpen({ type: "get" })}
					/>
				) : (
					later(files)
				)}
				{engines.data ? <Engines {...engines.data} /> : later(engines)}
			</>
		),
	};
	const tools: Record<Tab, ReactNode> = {
		models: null,
		services: <Button onPress={() => setOpen({ type: "address" })}>Add an address</Button>,
		machine: files.data && (
			<>
				<Button onPress={() => setOpen({ type: "own" })}>Use a file I have</Button>
				<Button look="main" onPress={() => setOpen({ type: "get" })}>
					Get a model
				</Button>
			</>
		),
	};
	return (
		<main className="flex h-full flex-col">
			<title>{`${tab === "models" ? "Models" : `${names[tab]} · Models`} · Roundhouse`}</title>
			<Bar title="Models" tools={tools[tab]} />
			{data && tab === "models" && (
				<Trouble
					providers={data.providers}
					files={files.data?.files ?? []}
					engines={engines.data?.engines}
					onKey={onKey}
				/>
			)}
			<Tabs<Tab>
				label="Models"
				className="flex-1"
				listClassName="shrink-0 px-3 md:px-4"
				value={tab}
				onChange={(to) => navigate(to === "models" ? "/models" : `/models/${to}`)}
				tabs={tabs.map((id) => ({ id, label: names[id], panel: id === tab && panel(panels[id]()) }))}
			/>
			{open?.type === "key" && <KeyDialog provider={open.provider} onClose={close} />}
			{open?.type === "address" && <AddressDialog onClose={close} />}
			{open?.type === "edit" && <EditDialog model={open.model} onClose={close} />}
			{open?.type === "get" && files.data && <GetModel machine={files.data.machine} onClose={close} />}
			{open?.type === "own" && <OwnFile onClose={close} />}
		</main>
	);
}
