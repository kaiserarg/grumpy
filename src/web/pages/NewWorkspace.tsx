import { useNavigate } from "react-router";
import { ErrorNote, TextField } from "@/components/app";
import { SignInFirst } from "@/components/SignInFirst";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { fields, useAction } from "@/lib/hooks";
import { useMe } from "@/lib/me";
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
