import { useState } from "react";
import { Link } from "react-router";
import { ErrorNote, Loading, Page } from "@/components/app";
import { RuleList } from "@/components/gate/rules/RuleList";
import { TryIt } from "@/components/gate/rules/TryIt";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import { useServers } from "@/lib/servers";
import type { Policy } from "../../../gate/policy";
import type { PolicyAnswer } from "../../../shared/rules";

/** What agents may do in this workspace, as sentences. */
export function Rules() {
	const workspace = useWorkspace();
	const path = `/workspaces/${workspace.id}/gate/policy`;
	const { data, error, reload } = useApi<PolicyAnswer>(path);
	const { servers = [] } = useServers();
	const [adding, setAdding] = useState(false);
	const isAdmin = workspace.role !== "member";
	const save = async (policy: Policy) => {
		try {
			await api("PUT", path, { policy, basedOn: data?.updatedAt ?? null });
		} finally {
			// Also when it was refused, because someone else's rules may be there now.
			await reload();
		}
	};
	const apart = servers.filter(({ policy }) => policy);
	return (
		<Page
			title="Rules"
			actions={
				isAdmin &&
				data && (
					<Button id="add-rule" size="sm" onClick={() => setAdding(true)}>
						Add rule
					</Button>
				)
			}
		>
			<section aria-labelledby="without" className="max-w-prose space-y-2 text-sm">
				<h2 id="without" className="font-medium">
					Without a rule
				</h2>
				<p className="text-muted-foreground">
					Agents can look at the folders, containers and databases that a server is set up with.
					Every change waits for approval. Some things never run, whatever the rules say: more than
					1,000 rows at once, and the system's own files, such as passwords, SSH keys and scheduled
					jobs.
				</p>
			</section>
			<section aria-labelledby="your-rules" className="space-y-3">
				<h2 id="your-rules" className="text-sm font-medium">
					Your rules
				</h2>
				<ErrorNote>{error?.message}</ErrorNote>
				{!data && !error && <Loading />}
				{data?.policy.rules.length === 0 && (
					<div className="space-y-1 border-y py-6 text-sm">
						<p className="font-medium">No rules yet</p>
						<p className="max-w-prose text-muted-foreground">
							That is a safe way to start. Add one to keep something private, or to let small
							changes run without asking.
						</p>
					</div>
				)}
				{data && (
					<RuleList
						label="Your rules"
						policy={data.policy}
						servers={servers.filter(({ policy }) => !policy)}
						onSave={isAdmin ? save : undefined}
						adding={adding}
						onAdded={() => setAdding(false)}
						addButton="add-rule"
					/>
				)}
				{data?.updatedAt && (
					<p className="text-xs text-muted-foreground">
						Last changed by {data.updatedBy},{" "}
						{new Date(data.updatedAt).toLocaleString(undefined, {
							dateStyle: "medium",
							timeStyle: "short",
						})}
						.
					</p>
				)}
				{!isAdmin && (
					<p className="text-sm text-muted-foreground">Only admins can change the rules.</p>
				)}
				{apart.length > 0 && (
					<p className="text-sm wrap-anywhere text-muted-foreground">
						These rules don't count on{" "}
						{apart.map((server, at) => (
							<span key={server.id}>
								{at > 0 && ", "}
								<Link
									to={`/w/${workspace.id}/servers/${server.id}`}
									className="text-foreground underline underline-offset-4"
								>
									{server.name}
								</Link>
							</span>
						))}
						, which {apart.length > 1 ? "have rules" : "has rules"} of{" "}
						{apart.length > 1 ? "their" : "its"} own in this app.
					</p>
				)}
			</section>
			{data && (
				<section aria-labelledby="try-it" className="space-y-4 border-t pt-6">
					<div className="space-y-1 text-sm">
						<h2 id="try-it" className="font-medium">
							Try it
						</h2>
						<p className="text-muted-foreground">
							What would happen if an agent asked. Nothing is sent anywhere.
						</p>
					</div>
					<TryIt policy={data.policy} servers={servers} />
				</section>
			)}
		</Page>
	);
}
