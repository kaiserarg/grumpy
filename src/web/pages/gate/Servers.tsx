import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { ErrorNote, Loading, Page, TextField } from "@/components/app";
import type { Code } from "@/components/gate/SetUpServer";
import { ServerDot } from "@/components/gate/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { fields, useAction } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import { useServers } from "@/lib/servers";
import type { Server } from "../../../gate/records";
import { product } from "../../../shared/product";

export function Servers() {
	const workspace = useWorkspace();
	const { servers, error } = useServers();
	const [adding, setAdding] = useState(false);
	const isAdmin = workspace.role !== "member";
	const add = (
		<Button id="add-server" size="sm" onClick={() => setAdding(true)}>
			Add server
		</Button>
	);
	return (
		<Page title="Servers" actions={isAdmin && servers && servers.length > 0 && add}>
			<ErrorNote>{error?.message}</ErrorNote>
			{!servers && !error && <Loading />}
			{servers?.length === 0 && (
				<div className="max-w-prose space-y-3 py-6 text-sm">
					<p className="text-base font-medium">No servers yet</p>
					<p className="text-muted-foreground">
						Add the server that your agents work on. A small program there, the connector, opens a
						connection from the inside, so you don't open a port. It decides for itself what may
						run.
					</p>
					{isAdmin ? add : <p className="text-muted-foreground">Only admins can add a server.</p>}
				</div>
			)}
			{servers && servers.length > 0 && (
				<ul aria-label="Servers" className="divide-y border-y">
					{servers.map((server) => (
						<li
							key={server.id}
							className="relative flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5 text-sm"
						>
							<div className="min-w-0 flex-1 basis-40 space-y-0.5">
								<Link
									to={server.id}
									className="font-medium wrap-anywhere outline-none after:absolute after:inset-0 hover:underline focus-visible:after:rounded-md focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
								>
									{server.name}
								</Link>
								<p className="wrap-anywhere text-muted-foreground">{summary(server)}</p>
							</div>
							{!server.inPlan && <Badge variant="outline">Over the plan's limit</Badge>}
							{server.about?.paused && <Badge variant="secondary">Paused</Badge>}
							{server.enrolledAt ? (
								<ServerDot online={server.online} />
							) : (
								<span className="shrink-0 text-xs text-muted-foreground">Not set up</span>
							)}
						</li>
					))}
				</ul>
			)}
			<Dialog open={adding} onOpenChange={setAdding}>
				<DialogContent onCloseAutoFocus={() => document.getElementById("add-server")?.focus()}>
					<AddServer />
				</DialogContent>
			</Dialog>
		</Page>
	);
}

function summary({ enrolledAt, about, online, lastSeenAt }: Server) {
	if (!enrolledAt) return "Waiting to be connected";
	const databases = about?.databases.length ?? 0;
	return [
		about?.hostname,
		databases > 0 && `${databases} ${databases === 1 ? "database" : "databases"}`,
		!online && lastSeenAt && `last seen ${new Date(lastSeenAt).toLocaleString()}`,
	]
		.filter(Boolean)
		.join(" · ");
}

function AddServer() {
	const workspace = useWorkspace();
	const navigate = useNavigate();
	const { run, busy, error } = useAction(async ({ name }: Record<string, string>) => {
		const { server, code, expiresAt } = await api<{ server: Server } & Code>(
			"POST",
			`/workspaces/${workspace.id}/gate/servers`,
			{ name },
		);
		// The code is shown there once. It isn't in the address, which people share.
		navigate(server.id, { state: { code, expiresAt } satisfies Code });
	});
	return (
		<>
			<DialogHeader>
				<DialogTitle>Add a server</DialogTitle>
				<DialogDescription>
					Next, you get a few commands to run on it. You need to be able to sign in there as an
					administrator.
				</DialogDescription>
			</DialogHeader>
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				<TextField
					label="Name"
					name="name"
					placeholder="web-1"
					autoComplete="off"
					autoFocus
					required
					hint="So that you know which one an agent means."
				/>
				<p className="text-sm text-muted-foreground">
					{product.name} is an early preview. Don't use it on production until an outside security
					review.
				</p>
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Add server
				</Button>
			</form>
		</>
	);
}
