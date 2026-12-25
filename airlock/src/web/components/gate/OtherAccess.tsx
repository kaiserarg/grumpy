import { product } from "../../../shared/product";
import { Mono } from "./ui";

const PLACES: { what: string; how: string; names?: string }[] = [
	{
		what: "SSH keys",
		how: "Remove the agent's keys from the server, and don't leave your own loaded where it runs.",
		names: "~/.ssh, ssh-agent, authorized_keys",
	},
	{
		what: "Database addresses",
		how: "Give the project a test database, and change every password an agent has seen.",
		names: ".env, DATABASE_URL",
	},
	{
		what: "Cloud and hosting keys",
		how: "They can delete a whole server, its disks and its backups. Sign out of the command line tools too.",
		names: "aws, gcloud, hcloud, doctl, wrangler, terraform",
	},
	{
		what: "Hosting panels",
		how: "Take away API tokens for the panel that runs your apps.",
		names: "Coolify, Dokploy, Portainer",
	},
	{
		what: "Other tools the agent has",
		how: "Remove connections in its settings that reach the same server or database directly.",
		names: "MCP servers for SSH, Postgres or Docker",
	},
	{
		what: "Docker from a distance",
		how: "A Docker connection to the server is as good as full control of it.",
		names: "DOCKER_HOST, docker context",
	},
	{
		what: "Deployments",
		how: "Whoever can push code that deploys by itself can change the server. Protect that branch.",
		names: "GitHub tokens, deploy hooks",
	},
];

/** What else lets an agent reach a server. The door is no use beside an open window. */
export function OtherAccess() {
	return (
		<div className="space-y-4">
			<p>
				{product.name} only controls what goes through it. An agent that has another way in can
				still do anything there. Go through this list where your agents run:
			</p>
			<ul className="divide-y border-y">
				{PLACES.map(({ what, how, names }) => (
					<li key={what} className="space-y-1 py-3">
						<p className="font-medium">{what}</p>
						<p className="text-muted-foreground">{how}</p>
						{names && (
							<p className="text-muted-foreground">
								Look for: <Mono>{names}</Mono>
							</p>
						)}
					</li>
				))}
			</ul>
		</div>
	);
}
