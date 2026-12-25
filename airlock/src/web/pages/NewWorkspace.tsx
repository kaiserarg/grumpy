import { Link, useNavigate } from "react-router";
import { ErrorNote, TextField } from "@/components/app";
import { SignInFirst } from "@/components/SignInFirst";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { fields, useAction } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { lastWorkspace } from "@/lib/workspace";
import { Narrow } from "./SignIn";

export function NewWorkspace() {
	const { me, reload } = useMe();
	const navigate = useNavigate();
	const { run, busy, error } = useAction(async (input: object) => {
		const { id } = await api<{ id: string }>("POST", "/workspaces", input);
		await reload();
		navigate(`/w/${id}`);
	});
	if (!me) return <SignInFirst />;
	const back = lastWorkspace(me);
	return (
		<Narrow title="Create a workspace">
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				<TextField label="Workspace name" name="name" maxLength={80} required />
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Create workspace
				</Button>
			</form>
			{back && (
				<Button asChild variant="ghost" className="mt-2 w-full">
					<Link to={`/w/${back.id}`}>
						<span className="truncate">Back to {back.name}</span>
					</Link>
				</Button>
			)}
		</Narrow>
	);
}
