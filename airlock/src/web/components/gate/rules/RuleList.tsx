import { useState } from "react";
import { toast } from "sonner";
import { Confirm } from "@/components/Confirm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { Policy, Rule } from "../../../../gate/policy";
import type { Server } from "../../../../gate/records";
import { ruleNote, ruleSentence } from "../../../../gate/sentences";
import { stricterOnServer } from "../../../../shared/compare";
import { CommandBlock, Mono, showHidden } from "../ui";
import { draftOf } from "./fields";
import { RuleForm } from "./RuleForm";

/** Where a server keeps the rules that only its owner can change. */
export const POLICY_FILE = "/etc/airlock/policy.json";

/**
 * Rules as sentences. With `onSave` they can be changed: it gets all of them, and throws if it can't.
 * `servers` are those the rules are for, to say where a server's own file is stricter.
 */
export function RuleList({
	label,
	policy,
	servers = [],
	onSave,
	adding = false,
	onAdded,
	addButton,
}: {
	label: string;
	policy: Policy;
	servers?: Server[];
	onSave?: (policy: Policy) => Promise<unknown>;
	/** Whether the form for a new rule is open. */
	adding?: boolean;
	onAdded?: () => void;
	/** The id of the button that opens it. */
	addButton?: string;
}) {
	const [editing, setEditing] = useState<Rule>();
	const [removing, setRemoving] = useState<Rule>();
	const save = (rules: Rule[]) => onSave?.({ ...policy, rules });
	const { rules } = policy;
	return (
		<>
			{rules.length > 0 && (
				<ul aria-label={label} className="divide-y border-y">
					{rules.map((rule) => (
						<li key={rule.id} className="space-y-3 py-4 text-sm">
							<div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
								<div className="min-w-0 flex-1 basis-64 space-y-1">
									<p className="font-medium wrap-anywhere">{showHidden(ruleSentence(rule))}</p>
									<RuleNote rule={rule} />
									<p className="text-xs text-muted-foreground">
										<Mono>{rule.id}</Mono>
									</p>
								</div>
								{onSave && (
									<div className="flex gap-2">
										{draftOf(rule) && (
											<Button
												id={`edit-${rule.id}`}
												size="sm"
												variant="outline"
												aria-label={`Change: ${ruleSentence(rule)}`}
												onClick={() => setEditing(rule)}
											>
												Change
											</Button>
										)}
										<Button
											size="sm"
											variant="outline"
											aria-label={`Remove: ${ruleSentence(rule)}`}
											onClick={() => setRemoving(rule)}
										>
											Remove
										</Button>
									</div>
								)}
							</div>
							<Stricter rule={rule} servers={servers} />
						</li>
					))}
				</ul>
			)}
			<Dialog open={adding} onOpenChange={() => onAdded?.()}>
				<DialogContent
					className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
					onCloseAutoFocus={() => addButton && document.getElementById(addButton)?.focus()}
				>
					<RuleForm
						onSave={async (rule) => {
							await save([...rules, rule]);
							onAdded?.();
							toast.success("Rule added");
						}}
					/>
				</DialogContent>
			</Dialog>
			<Dialog open={editing !== undefined} onOpenChange={() => setEditing(undefined)}>
				<DialogContent
					className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
					onCloseAutoFocus={() => editing && document.getElementById(`edit-${editing.id}`)?.focus()}
				>
					{editing && (
						<RuleForm
							rule={editing}
							onSave={async (rule) => {
								await save(rules.map((each) => (each.id === rule.id ? rule : each)));
								setEditing(undefined);
								toast.success("Rule saved");
							}}
						/>
					)}
				</DialogContent>
			</Dialog>
			{removing && (
				<Confirm
					title="Remove this rule?"
					description={`${showHidden(ruleSentence(removing))}. Without it, the other rules count, and where none fits, looking runs and changes wait for approval.`}
					action="Remove"
					onConfirm={async () => {
						await save(rules.filter(({ id }) => id !== removing.id));
						toast.success("Rule removed");
					}}
					onClose={() => setRemoving(undefined)}
				/>
			)}
		</>
	);
}

function RuleNote({ rule }: { rule: Rule }) {
	const note = ruleNote(rule);
	return note ? <p className="wrap-anywhere text-muted-foreground">{showHidden(note)}</p> : null;
}

const names = (servers: Server[]) => {
	const all = servers.map(({ name }) => name);
	return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
};

/** The servers whose own file doesn't let this rule have its way. The server always wins. */
function Stricter({ rule, servers }: { rule: Rule; servers: Server[] }) {
	const found = servers.flatMap((server) => {
		const stricter = server.about && stricterOnServer(rule, server.about.policy);
		return stricter ? [{ server, ...stricter }] : [];
	});
	if (found.length === 0) return null;
	const groups = [
		{
			say: "it still waits for approval there",
			of: found.filter((f) => f.everywhere && f.outcome === "approve"),
		},
		{
			say: "it is never allowed there",
			of: found.filter((f) => f.everywhere && f.outcome === "never"),
		},
		{ say: "it doesn't fully apply there", of: found.filter((f) => !f.everywhere) },
	].filter(({ of }) => of.length > 0);
	return (
		<div className="space-y-2 border-l-2 pl-3 text-muted-foreground">
			{groups.map(({ say, of }) => (
				<p key={say} className="wrap-anywhere">
					<strong className="font-medium text-foreground">
						{names(of.map(({ server }) => server))}
					</strong>{" "}
					{of.length > 1 ? "have stricter files of their own" : "has a stricter file of its own"},
					so {say}.
				</p>
			))}
			{rule.outcome === "run" && (
				<details>
					<summary className="cursor-pointer rounded-sm underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
						Allow it there too
					</summary>
					<div className="space-y-2 pt-3">
						<p>
							On the server, add this to the list of rules in <Mono>{POLICY_FILE}</Mono>. If a
							stricter rule there covers the same, change or remove that one. Nobody can do this
							from here, and that is the point.
						</p>
						<CommandBlock
							label="Rule for the server's file"
							command={JSON.stringify(rule, null, 2)}
						/>
					</div>
				</details>
			)}
		</div>
	);
}
