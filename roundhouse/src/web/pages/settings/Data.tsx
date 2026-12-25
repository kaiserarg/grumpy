import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { Backup } from "../../../shared/settings.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { bytes, count } from "../../lib/words.ts";
import { Button, Dialog, Field, Problem, say } from "../../ui/index.tsx";
import { Row } from "./Row.tsx";
import { sayProblem } from "./use.ts";

const key = ["settings", "data"];
const day = (at: string) =>
	new Date(at).toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric" });
const moment = (at: string) =>
	new Date(at).toLocaleString("en-US", {
		day: "numeric",
		month: "short",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
const size = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1000))} KB` : bytes(n));

export default function Data() {
	const { data, isError, error, refetch } = useLive(key, ["settings"], () => read(api.settings.data.$get()));
	const [asking, setAsking] = useState<{ what: "restore" | "delete"; backup: Backup } | null>(null);
	const kept = {
		onSuccess: (now: unknown) => queries.setQueryData(key, now),
		onError: sayProblem,
		onSettled: () => setAsking(null),
	};
	const make = useMutation({ mutationFn: () => read(api.settings.backups.$post()), ...kept });
	const restore = useMutation({
		mutationFn: (name: string) => read(api.settings.backups[":name"].restore.$post({ param: { name } })),
		...kept,
	});
	const cancel = useMutation({ mutationFn: () => read(api.settings.restore.$delete()), ...kept });
	const remove = useMutation({
		mutationFn: (name: string) => read(api.settings.backups[":name"].$delete({ param: { name } })),
		...kept,
	});
	if (isError) return <Problem error={error} retry={refetch} />;
	if (!data) return <div aria-busy="true" />;
	return (
		<div className="settings-rows">
			<Row
				name="Where it is"
				about="Everything stays on this computer, in one folder that only you can read."
			>
				<code className="path">{data.folder}</code>
				<p>
					{size(data.bytes)}, with {count(data.conversations)}{" "}
					{data.conversations === 1 ? "conversation" : "conversations"} and {count(data.requests)}{" "}
					{data.requests === 1 ? "request" : "requests"}
					{data.since ? ` since ${day(data.since)}` : ""}.
				</p>
			</Row>
			<Row
				name="Backups"
				about={
					<>
						Whole copies of the database. The stored keys in them are encrypted, and open only with the file{" "}
						<code>master.key</code> from the folder above.
					</>
				}
			>
				{data.restoring && (
					<div className="problem" role="status">
						<span>{data.restoring} will be restored when you stop the hub and start it again.</span>
						<Button small onPress={() => cancel.mutate()}>
							Don't restore
						</Button>
					</div>
				)}
				<Button onPress={() => make.mutate()} isDisabled={make.isPending}>
					{make.isPending ? "Backing up…" : "Back up now"}
				</Button>
				{data.backups.length > 0 && (
					<div className="table-wrap" style={{ width: "100%" }}>
						<table className="table">
							<thead>
								<tr>
									<th>Made</th>
									<th className="num">Size</th>
									<th>
										<span className="sr">Actions</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{data.backups.map((backup) => (
									<tr key={backup.name}>
										<td>
											<strong>{moment(backup.at)}</strong>
											{backup.name.startsWith("before-restore") && (
												<span className="quiet"> before a restore</span>
											)}
										</td>
										<td className="num">{size(backup.bytes)}</td>
										<td className="num">
											<Button
												small
												isDisabled={data.restoring === backup.name}
												aria-label={`Restore the backup of ${moment(backup.at)}`}
												onPress={() => setAsking({ what: "restore", backup })}
											>
												Restore
											</Button>{" "}
											<Button
												small
												look="bare"
												isDisabled={data.restoring === backup.name}
												aria-label={`Delete the backup of ${moment(backup.at)}`}
												onPress={() => setAsking({ what: "delete", backup })}
											>
												Delete
											</Button>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</Row>
			<Row
				name="Export"
				about="Everything as one JSON file, to read or to use elsewhere. Stored keys are left out. Conversations are in it as you wrote them."
			>
				<a className="button" href="/api/settings/export" download>
					Export as JSON
				</a>
			</Row>
			<Row
				name="Delete old requests"
				about="Removes them from the usage history. Conversations, tasks and what the router learned stay."
			>
				<Forget />
			</Row>
			<Dialog
				open={asking !== null}
				onClose={() => setAsking(null)}
				title={asking?.what === "restore" ? "Restore this backup?" : "Delete this backup?"}
				actions={
					<>
						<Button onPress={() => setAsking(null)}>Cancel</Button>
						{asking?.what === "restore" ? (
							<Button look="main" onPress={() => restore.mutate(asking.backup.name)}>
								Restore at the next start
							</Button>
						) : (
							<Button look="danger" onPress={() => asking && remove.mutate(asking.backup.name)}>
								Delete backup
							</Button>
						)}
					</>
				}
			>
				{asking && (
					<p>
						{asking.what === "restore"
							? `When you start the hub the next time, it goes back to ${moment(asking.backup.at)}. What you have now is kept as a backup of its own.`
							: `The copy from ${moment(asking.backup.at)} is removed for good.`}
					</p>
				)}
			</Dialog>
		</div>
	);
}

function Forget() {
	const [text, setText] = useState("");
	const [asking, setAsking] = useState<{ before: string; requests: number } | null>(null);
	/** Midnight here, not in London. */
	const before = /^\d{4}-\d\d-\d\d$/.test(text) ? new Date(`${text}T00:00:00`) : null;
	const ok = before !== null && !Number.isNaN(before.getTime());
	const look = useMutation({
		mutationFn: async (at: string) => ({
			before: at,
			...(await read(api.settings.ledger.count.$post({ json: { before: at } }))),
		}),
		onSuccess: (found) => (found.requests ? setAsking(found) : say("There are no requests before that day.")),
		onError: sayProblem,
	});
	const forget = useMutation({
		mutationFn: (at: string) => read(api.settings.ledger.forget.$post({ json: { before: at } })),
		onSuccess: ({ requests }) =>
			say(`${count(requests)} ${requests === 1 ? "request" : "requests"} deleted.`),
		onError: sayProblem,
		onSettled: () => setAsking(null),
	});
	return (
		<>
			<div className="buttons">
				<Field label="Before" type="date" value={text} onChange={setText} />
				<Button isDisabled={!ok || look.isPending} onPress={() => ok && look.mutate(before.toISOString())}>
					Delete requests
				</Button>
			</div>
			<Dialog
				open={asking !== null}
				onClose={() => setAsking(null)}
				title="Delete these requests?"
				actions={
					<>
						<Button onPress={() => setAsking(null)}>Cancel</Button>
						<Button look="danger" onPress={() => asking && forget.mutate(asking.before)}>
							Delete {asking && count(asking.requests)} {asking?.requests === 1 ? "request" : "requests"}
						</Button>
					</>
				}
			>
				{asking && (
					<p>
						All from before {day(asking.before)}. Usage charts and totals will no longer have them. This can't
						be undone, except from a backup.
					</p>
				)}
			</Dialog>
		</>
	);
}
