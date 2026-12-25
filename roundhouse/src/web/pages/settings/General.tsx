import { useMutation } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { SecretsMode } from "../../../shared/settings.ts";
import { api, queries, read } from "../../lib/data.ts";
import { setTheme, type Theme, theme } from "../../lib/theme.ts";
import { Choice, Problem, Select } from "../../ui/index.tsx";
import { Row, Rows } from "./Row.tsx";
import { sayProblem, useChange, useSettings } from "./use.ts";

const modes: { id: SecretsMode; label: string }[] = [
	{ id: "replace", label: "Replace" },
	{ id: "warn", label: "Warn" },
	{ id: "off", label: "Off" },
];
const meaning: Record<SecretsMode, string> = {
	replace:
		"The model gets a marker instead of the key. In its answer, and in the commands and files it writes, the key is put back.",
	warn: "Keys are sent as they are. The conversation says that it happened.",
	off: "Nobody looks. Keys are sent as they are.",
};

export default function General() {
	const [now, setNow] = useState(theme);
	const settings = useSettings();
	const change = useChange();
	const own = useMutation({
		mutationFn: ({ id, secrets }: { id: string; secrets: SecretsMode | null }) =>
			read(api.settings.projects[":id"].secrets.$put({ param: { id }, json: { secrets } })),
		onSuccess: (all) => queries.setQueryData(["settings"], all),
		onError: sayProblem,
	});
	const { data } = settings;
	const apart = data?.projects.filter((project) => project.secrets).length ?? 0;
	return (
		<Rows>
			<Row
				name="Appearance"
				about="For this browser."
				control={
					<Choice<Theme>
						label="Appearance"
						options={[
							{ id: "system", label: "Like the system" },
							{ id: "light", label: "Light" },
							{ id: "dark", label: "Dark" },
						]}
						value={now}
						onChange={(next) => {
							setTheme(next);
							setNow(next);
						}}
					/>
				}
			/>
			<Row
				name="Keys and passwords"
				about="What happens when a message, a file or the output of a command has a key in it and is about to go to a cloud model."
				control={
					data && (
						<Choice
							label="Keys and passwords"
							options={modes}
							value={data.secrets}
							onChange={(secrets) => change.mutate({ secrets })}
						/>
					)
				}
			>
				{settings.isError && <Problem error={settings.error} retry={settings.refetch} />}
				{data && (
					<>
						<div className="grid max-w-prose gap-1.5">
							<p aria-live="polite">{meaning[data.secrets]}</p>
							<p className="text-muted-foreground text-xs/relaxed">
								Found by shape: API keys, tokens, private keys, passwords in addresses and .env lines.
								Something without a known shape is not found.
							</p>
						</div>
						{data.projects.length > 0 && (
							<Collapsible defaultExpanded={apart > 0} className="group/own">
								<CollapsibleTrigger className="-ml-1 flex items-center gap-1.5 rounded-md px-1 py-1 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-10">
									<ChevronRightIcon
										aria-hidden
										className="size-4 text-muted-foreground transition-transform group-data-expanded/own:rotate-90"
									/>
									{apart
										? `${apart} of ${data.projects.length} projects ${apart === 1 ? "does" : "do"} it differently`
										: "Different for one project"}
								</CollapsibleTrigger>
								<CollapsibleContent>
									<ul className="mt-2 divide-y border-y">
										{data.projects.map((project) => (
											<li key={project.id} className="flex items-center justify-between gap-6 py-1.5">
												<span className="min-w-0 wrap-anywhere">{project.name}</span>
												<Select<SecretsMode | "same">
													label={`Keys and passwords in ${project.name}`}
													hideLabel
													small
													className="w-40 shrink-0"
													options={[{ id: "same", label: "Same as above" }, ...modes]}
													value={project.secrets ?? "same"}
													onChange={(secrets) =>
														own.mutate({ id: project.id, secrets: secrets === "same" ? null : secrets })
													}
												/>
											</li>
										))}
									</ul>
								</CollapsibleContent>
							</Collapsible>
						)}
					</>
				)}
			</Row>
		</Rows>
	);
}
