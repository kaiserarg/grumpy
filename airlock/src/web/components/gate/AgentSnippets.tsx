import { CommandBlock } from "@/components/gate/ui";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { product } from "../../../shared/product";

const server = product.name.toLowerCase();
const variable = `${product.name.toUpperCase()}_TOKEN`;

/**
 * How to connect an agent with this token. Each follows the agent's own documentation, as of December 2026:
 * code.claude.com/docs/en/mcp, learn.chatgpt.com/docs/extend/mcp and cursor.com/docs/mcp.
 */
export function AgentSnippets({ token }: { token: string }) {
	const url = `${location.origin}/mcp`;
	const cursor = {
		mcpServers: { [server]: { url, headers: { Authorization: `Bearer ${token}` } } },
	};
	return (
		<Tabs defaultValue="claude" className="gap-4">
			<TabsList aria-label="Which agent">
				<TabsTrigger value="claude" className="px-3">
					Claude Code
				</TabsTrigger>
				<TabsTrigger value="codex" className="px-3">
					Codex
				</TabsTrigger>
				<TabsTrigger value="cursor" className="px-3">
					Cursor
				</TabsTrigger>
			</TabsList>
			<TabsContent value="claude" className="space-y-3">
				<p>Run this in a terminal on the computer where Claude Code runs.</p>
				<CommandBlock
					label="Terminal"
					command={`claude mcp add --transport http --scope user ${server} ${url} --header "Authorization: Bearer ${token}"`}
				/>
			</TabsContent>
			<TabsContent value="codex" className="space-y-3">
				<p>Add this to the file that Codex reads its settings from.</p>
				<CommandBlock
					label="~/.codex/config.toml"
					command={`[mcp_servers.${server}]\nurl = "${url}"\nbearer_token_env_var = "${variable}"`}
				/>
				<p>
					Then set the token where Codex can read it. Add this line to your shell's profile, such as
					~/.zshrc, and start Codex from a new terminal.
				</p>
				<CommandBlock label="Shell profile" command={`export ${variable}="${token}"`} />
			</TabsContent>
			<TabsContent value="cursor" className="space-y-3">
				<p>
					Add this to the file in your home folder, not to one in a project, where the token could
					end up in Git.
				</p>
				<CommandBlock label="~/.cursor/mcp.json" command={JSON.stringify(cursor, null, 2)} />
			</TabsContent>
		</Tabs>
	);
}
