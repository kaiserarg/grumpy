import { type ReactNode, useState } from "react";
import { ErrorNote } from "@/components/app";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import type { Server } from "../../../gate/records";
import { CommandBlock, Mono, TimeLeft } from "./ui";

/** Connects a server. It works once, for ten minutes. */
export type Code = { code: string; expiresAt: number };

/** Parts of the server's settings, as in connector/README.md. */
const SETTINGS = `"databases": {
  "shop": {
    "readUrl": "postgres://airlock_read:PASSWORD@127.0.0.1/shop",
    "writeUrl": "postgres://airlock_write:PASSWORD@127.0.0.1/shop"
  }
},
"dockerSocket": "/var/run/docker.sock"`;

/**
 * The steps from a bare server to a connected one. Nothing that somebody typed, such as the server's
 * name, goes into a command.
 */
export function SetUpServer({ server, first }: { server: Server; first: Code | null }) {
	const workspace = useWorkspace();
	const [code, setCode] = useState(first);
	const [over, setOver] = useState(() => first !== null && first.expiresAt <= Date.now());
	const isAdmin = workspace.role !== "member";
	const fresh = useAction(async () => {
		setCode(await api<Code>("POST", `/workspaces/${workspace.id}/gate/servers/${server.id}/code`));
		setOver(false);
	});
	const enrolled = server.enrolledAt !== null;
	if (!isAdmin && !enrolled) {
		return <p className="text-sm">An admin still has to connect this server.</p>;
	}
	const usable = code && !over;
	return (
		<div className="max-w-2xl space-y-6 text-sm">
			<ol className="space-y-6">
				<Step number={1} title="Install the connector" done={enrolled}>
					<p className="text-muted-foreground">
						It needs Linux with systemd, and Node.js 22.18 or newer. Copy the source code to the
						server, and run this in its folder. You can read every line first:{" "}
						<Mono>connector/README.md</Mono> says what goes where.
					</p>
					<CommandBlock label="On the server" command="sudo connector/install/install.sh" />
				</Step>
				<Step number={2} title="Connect it to this workspace" done={enrolled}>
					{!enrolled && usable && (
						<>
							<CommandBlock
								label="On the server"
								command={`sudo airlock enroll ${location.origin} ${code.code}`}
							/>
							<p className="text-muted-foreground">
								The code works once, for another{" "}
								<TimeLeft
									key={code.code}
									until={code.expiresAt}
									onEnd={() => setOver(true)}
									className="font-medium text-foreground"
								/>
								. It isn't shown again after you leave this page.
							</p>
						</>
					)}
					{!enrolled && !usable && (
						<>
							<p className="text-muted-foreground">
								{over
									? "The code ran out. Codes only work for ten minutes."
									: "This takes a code that works once, for ten minutes. A new one ends the one before."}
							</p>
							<Button size="sm" disabled={fresh.busy} onClick={() => fresh.run()}>
								Make a new code
							</Button>
						</>
					)}
					<ErrorNote>{fresh.error}</ErrorNote>
				</Step>
				<Step number={3} title="Say what agents may be let into" done={false}>
					<p className="text-muted-foreground">
						What you don't name can't be reached. Name each folder, with everything in it:
					</p>
					<CommandBlock label="On the server" command="sudo airlock folders add /srv/shop" />
					<p className="text-muted-foreground">
						Databases and Docker go into <Mono>/etc/airlock/connector.json</Mono>. Addresses and
						passwords stay on the server. Leave out what you don't need. How to make the two
						database users is in <Mono>connector/README.md</Mono>: one can only read.
					</p>
					<CommandBlock label="An example for connector.json" command={SETTINGS} />
				</Step>
				<Step number={4} title="Start it" done={false}>
					<CommandBlock
						label="On the server"
						command="sudo systemctl enable --now airlock-helper airlock"
					/>
				</Step>
			</ol>
			<p role="status" className="border-t pt-4 text-muted-foreground">
				{enrolled
					? "The server has its key. Waiting for it to start…"
					: "Waiting for the server. This page notices by itself."}
			</p>
		</div>
	);
}

function Step({
	number,
	title,
	done,
	children,
}: {
	number: number;
	title: string;
	done: boolean;
	children: ReactNode;
}) {
	return (
		<li className="grid grid-cols-[1.5rem_1fr] gap-x-2">
			<span aria-hidden className="font-mono text-muted-foreground tabular-nums">
				{number}
			</span>
			<div className="min-w-0 space-y-3">
				<h2 className="font-medium">
					{title}
					{done && <span className="font-normal text-muted-foreground"> · done</span>}
				</h2>
				{!done && children}
			</div>
		</li>
	);
}
