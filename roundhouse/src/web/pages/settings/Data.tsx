import { useMutation } from "@tanstack/react-query";
import { cn } from "cn";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Backup } from "../../../shared/settings.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { bytes, count } from "../../lib/words.ts";
import { Button, Dialog, Field, IconButton, Lamp, Loading, Problem, say } from "../../ui/index.tsx";
import { Row, Rows } from "./Row.tsx";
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
	if (!data) return <Loading />;
	return (
		<>
			<Rows>
				<Row name="Where it is" about="All of it is in one folder on this computer that only you can read.">
					<div className="grid gap-1">
						<code className="wrap-anywhere">{data.folder}</code>
						<p className="text-muted-foreground">
							{size(data.bytes)}, with {count(data.conversations)}{" "}
							{data.conversations === 1 ? "conversation" : "conversations"} and {count(data.requests)}{" "}
							{data.requests === 1 ? "request" : "requests"}
							{data.since ? ` since ${day(data.since)}` : ""}.
						</p>
					</div>
				</Row>
				<Row
					name="Export"
					about="Everything as one JSON file, to read or to use elsewhere. Stored keys are left out. Conversations are in it as you wrote them."
					control={
						<a
							className={cn(buttonVariants({ variant: "outline" }), "pointer-coarse:min-h-10")}
							href="/api/settings/export"
							download
						>
							Export as JSON
						</a>
					}
				/>
				<Row
					name="Backups"
					about={
						<>
							Whole copies of the database. The stored keys in them are encrypted, and open only with the file{" "}
							<code>master.key</code> from the folder above.
						</>
					}
					control={
						<Button onPress={() => make.mutate()} isDisabled={make.isPending}>
							{make.isPending ? "Backing up…" : "Back up now"}
						</Button>
					}
				>
					{data.restoring && (
						<div
							role="status"
							className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg border border-attention/50 px-3 py-2.5"
						>
							<Lamp state="look" className="wrap-anywhere flex-[1_1_14rem]">
								{data.restoring} will be restored when you stop the hub and start it again.
							</Lamp>
							<Button small onPress={() => cancel.mutate()}>
								Don't restore
							</Button>
						</div>
					)}
					{data.backups.length > 0 ? (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Made</TableHead>
									<TableHead className="text-right">Size</TableHead>
									<TableHead>
										<span className="sr-only">Actions</span>
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{data.backups.map((backup) => (
									<TableRow key={backup.name} className="[&_td]:align-middle">
										<TableCell>
											{moment(backup.at)}
											{backup.name.startsWith("before-restore") && (
												<span className="text-muted-foreground"> before a restore</span>
											)}
										</TableCell>
										<TableCell className="whitespace-nowrap text-right">{size(backup.bytes)}</TableCell>
										<TableCell className="whitespace-nowrap py-1.5 text-right align-middle">
											<Button
												small
												look="bare"
												isDisabled={data.restoring === backup.name}
												aria-label={`Restore the backup of ${moment(backup.at)}`}
												onPress={() => setAsking({ what: "restore", backup })}
											>
												Restore
											</Button>
											<IconButton
												small
												isDisabled={data.restoring === backup.name}
												label={`Delete the backup of ${moment(backup.at)}`}
												onPress={() => setAsking({ what: "delete", backup })}
											>
												<Trash2Icon />
											</IconButton>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					) : (
						<p className="text-muted-foreground">There is no backup yet.</p>
					)}
				</Row>
			</Rows>
			<Forget />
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
		</>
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
			<div className="mt-4 rounded-lg border border-destructive/40 px-4">
				<Row
					name="Delete old requests"
					about="Removes them from the usage history for good. Conversations, tasks and what the router learned stay."
					control={
						<div className="flex items-end gap-2">
							<Field label="Before" type="date" className="w-40" value={text} onChange={setText} />
							<Button
								look="danger"
								isDisabled={!ok || look.isPending}
								onPress={() => ok && look.mutate(before.toISOString())}
							>
								Delete requests
							</Button>
						</div>
					}
				/>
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
