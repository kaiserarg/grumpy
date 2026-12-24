import { Navigate } from "react-router";
import { ErrorNote, Page, TextField } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { api } from "@/lib/api";
import { fields, useAction } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { lastWorkspace } from "@/lib/workspace";
import { Narrow } from "./SignIn";

export function Home() {
	return (
		<Page title="Home">
			<Empty>
				<EmptyHeader>
					<EmptyTitle>Nothing here yet</EmptyTitle>
					<EmptyDescription>The app's first screen goes here.</EmptyDescription>
				</EmptyHeader>
			</Empty>
		</Page>
	);
}

/** "/": goes to the workspace the person had open last, or offers to make one. */
export function Start() {
	const { me, reload } = useMe();
	const { run, busy, error } = useAction(async (input: object) => {
		await api("POST", "/workspaces", input);
		await reload();
	});
	if (!me) return <Navigate to="/login" replace />;
	const workspace = lastWorkspace(me);
	if (workspace) return <Navigate to={`/w/${workspace.id}`} replace />;
	return (
		<Narrow title="Create a workspace">
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				<TextField label="Workspace name" name="name" required />
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Create workspace
				</Button>
			</form>
		</Narrow>
	);
}
