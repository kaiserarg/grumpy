import { Link } from "react-router";
import type { Engine } from "../../../shared/engine.ts";
import type { LocalFile } from "../../../shared/local.ts";
import type { Provider } from "../../../shared/model.ts";
import { api, read } from "../../lib/data.ts";
import { Button, Lamp } from "../../ui/index.tsx";
import { act, stateOf } from "./data.ts";

/** What keeps models from being used, each with the way out. Not there when all is well. */
export function Trouble(props: {
	providers: Provider[];
	files: LocalFile[];
	/** Undefined until they are read. */
	engines: Engine[] | undefined;
	onKey: (provider: Provider) => void;
}) {
	const services = props.providers.filter((one) => stateOf(one)[0] === "halt");
	const files = props.files.filter((one) => one.state === "failed" || one.run.state === "failed");
	const stranded =
		props.engines &&
		!props.engines.some((one) => one.current) &&
		props.files.some((one) => one.state === "ready");
	if (!services.length && !files.length && !stranded) return null;
	return (
		<ul
			aria-label="What is wrong"
			className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b px-4 py-2 [&>li]:flex [&>li]:min-h-7 [&>li]:min-w-0 [&>li]:flex-wrap [&>li]:items-center [&>li]:gap-x-2 [&_a]:underline [&_a]:underline-offset-3"
		>
			{services.map((one) => (
				<li key={one.id}>
					<Lamp state="halt">
						{one.name}: {stateOf(one)[1].toLowerCase()}
					</Lamp>
					{one.health === "bad_key" ? (
						<Button small onPress={() => props.onKey(one)}>
							Replace key
						</Button>
					) : (
						<Button
							small
							onPress={() => act(read(api.models.providers[":id"].check.$post({ param: { id: one.id } })))}
						>
							Check again
						</Button>
					)}
				</li>
			))}
			{files.length > 0 && (
				<li>
					<Lamp state="halt">
						<Link to="/models/machine">
							{files.length > 1
								? `${files.length} model files don't work`
								: files[0]!.state === "ready"
									? `${files[0]!.label} didn't start`
									: files[0]!.got < files[0]!.bytes
										? `The download of ${files[0]!.label} stopped`
										: `${files[0]!.label} can't be used`}
						</Link>
					</Lamp>
				</li>
			)}
			{stranded && (
				<li>
					<Lamp state="look">
						<Link to="/models/machine">Your model files need an engine to run on</Link>
					</Lamp>
				</li>
			)}
		</ul>
	);
}
