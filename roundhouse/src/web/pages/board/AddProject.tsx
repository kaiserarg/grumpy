import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import type { Look } from "../../../shared/board.ts";
import { api, queries, read } from "../../lib/data.ts";
import { Button, Dialog, Field, Problem, Suggest } from "../../ui/index.tsx";

/** First the folder, then what was found in it: its checks run commands, so a person confirms them. */
export function AddProject({ open, onClose }: { open: boolean; onClose: () => void }) {
	const navigate = useNavigate();
	const [path, setPath] = useState("");
	const [folders, setFolders] = useState<string[]>([]);
	const [look, setLook] = useState<Look | null>(null);
	const [error, setError] = useState<unknown>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!open || look) return;
		let gone = false;
		// Suggestions only: when they fail, the path can still be typed.
		const timer = setTimeout(async () => {
			const found = await read(api.board.folders.$get({ query: { q: path } })).catch(() => null);
			if (found && !gone) setFolders(found.folders.map((folder) => folder.path));
		}, 120);
		return () => {
			gone = true;
			clearTimeout(timer);
		};
	}, [path, open, look]);

	const run = async (work: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
		} catch (problem) {
			setError(problem);
		}
		setBusy(false);
	};
	const close = () => {
		setLook(null);
		setError(null);
		onClose();
	};
	const find = () =>
		run(async () => {
			setLook(await read(api.board.look.$post({ json: { path: path.trim() } })));
		});
	const add = () =>
		run(async () => {
			const { path, name, target, checks, setup, repository, programs } = look!;
			const project = await read(
				api.board.projects.$post({
					json: {
						path,
						name,
						target,
						checks,
						setup,
						create: !repository,
						runsItsPrograms: programs.length > 0,
					},
				}),
			);
			await queries.invalidateQueries({ queryKey: ["board"] });
			setPath("");
			close();
			navigate(`/board/${project.id}`);
		});
	const edit = (change: Partial<Look>) => setLook({ ...look!, ...change });

	return (
		<Dialog
			open={open}
			onClose={close}
			title="Add a project"
			actions={
				look ? (
					<>
						<Button onPress={() => setLook(null)} isDisabled={busy} autoFocus={!!look.problem}>
							Another folder
						</Button>
						<Button
							look="main"
							onPress={() => void add()}
							isDisabled={busy || !!look.problem || !look.name.trim()}
						>
							{look.programs.length
								? "Let them run, and add it"
								: look.repository
									? "Add project"
									: "Make it and add it"}
						</Button>
					</>
				) : (
					<>
						<Button onPress={close}>Cancel</Button>
						<Button look="main" onPress={() => void find()} isDisabled={busy || !path.trim()}>
							Continue
						</Button>
					</>
				)
			}
		>
			{error !== null && <Problem error={error} />}
			{!look ? (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (path.trim()) void find();
					}}
				>
					<Suggest
						label="Folder"
						help="A git repository on this machine. If there is none, one can be made."
						placeholder="~/code/my-project"
						mono
						autoFocus
						value={path}
						onChange={setPath}
						options={folders}
					/>
				</form>
			) : look.problem ? (
				<Problem error={look.problem} />
			) : (
				<>
					<p>
						<code>{look.path}</code>
						{look.repository
							? `, on ${look.target}`
							: look.exists
								? " has no git repository yet. One will be made in it."
								: " doesn't exist yet. It will be made, with a git repository in it."}
					</p>
					{look.programs.length > 0 && (
						<>
							<p>
								This repository's own git settings start programs on your machine, outside the sandbox. Go on
								only if you know them.
							</p>
							<ul className="grid gap-1 [&_code]:wrap-anywhere">
								{look.programs.map(({ name, value }) => (
									<li key={`${name} ${value}`}>
										<code>
											{name} = {value}
										</code>
									</li>
								))}
							</ul>
						</>
					)}
					<Field label="Name" autoFocus value={look.name} onChange={(name) => edit({ name })} />
					<Field
						label="Checks"
						mono
						value={look.checks}
						onChange={(checks) => edit({ checks })}
						placeholder="npm test"
						help={
							look.from && look.checks
								? `Found in ${look.from}. This runs before anything lands, and has to pass.`
								: "The command that has to pass before anything lands. Without one, nothing is checked."
						}
					/>
					<Field
						label="Setup"
						mono
						value={look.setup}
						onChange={(setup) => edit({ setup })}
						placeholder="npm install"
						help="Runs once in each agent's copy of the project, and may use the network."
					/>
				</>
			)}
		</Dialog>
	);
}
