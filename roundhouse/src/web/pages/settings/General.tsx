import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { SecretsMode } from "../../../shared/settings.ts";
import { api, queries, read } from "../../lib/data.ts";
import { setTheme, type Theme, theme } from "../../lib/theme.ts";
import { Choice, Problem, Select } from "../../ui/index.tsx";
import { Row } from "./Row.tsx";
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
		<div className="settings-rows">
			<Row name="Appearance" about="For this browser.">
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
			</Row>
			<Row
				name="Keys and passwords"
				about="What happens when a message, a file or the output of a command has a key in it and is about to go to a cloud model. Found by shape: API keys, tokens, private keys, passwords in addresses and .env lines. Something without a known shape is not found."
			>
				{settings.isError && <Problem error={settings.error} retry={settings.refetch} />}
				{data && (
					<>
						<Choice
							label="Keys and passwords"
							options={modes}
							value={data.secrets}
							onChange={(secrets) => change.mutate({ secrets })}
						/>
						<p>{meaning[data.secrets]}</p>
						{data.projects.length > 0 && (
							<details className="settings-apart" open={apart > 0}>
								<summary>
									{apart
										? `${apart} of ${data.projects.length} projects ${apart === 1 ? "does" : "do"} it differently`
										: "Different for one project"}
								</summary>
								<div className="settings-own">
									{data.projects.map((project) => (
										<div key={project.id} style={{ display: "contents" }}>
											<span>{project.name}</span>
											<Select<SecretsMode | "same">
												label={`Keys and passwords in ${project.name}`}
												hideLabel
												options={[{ id: "same", label: "Same as above" }, ...modes]}
												value={project.secrets ?? "same"}
												onChange={(secrets) =>
													own.mutate({ id: project.id, secrets: secrets === "same" ? null : secrets })
												}
											/>
										</div>
									))}
								</div>
							</details>
						)}
					</>
				)}
			</Row>
		</div>
	);
}
