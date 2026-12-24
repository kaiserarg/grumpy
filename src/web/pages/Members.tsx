import { useState } from "react";
import { toast } from "sonner";
import { ErrorNote, Loading } from "@/components/app";
import { SettingsPage } from "@/components/SettingsLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { api } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import { useMe, useWorkspace } from "@/lib/me";
import type { Member } from "../../shared/schemas";

export function Members() {
	const workspace = useWorkspace();
	const { me } = useMe();
	const path = `/workspaces/${workspace.id}`;
	const { data, error, reload } = useApi<{ members: Member[] }>(`${path}/members`);
	const [link, setLink] = useState("");
	const invite = useAction(async () => {
		const { token } = await api<{ token: string }>("POST", `${path}/invites`, { role: "member" });
		setLink(`${location.origin}/join/${token}`);
	});
	const remove = useAction(async (id: string) => {
		await api("DELETE", `${path}/members/${id}`);
		await reload();
	});
	const copy = async () => {
		await navigator.clipboard.writeText(link);
		toast.success("Link copied");
	};
	const isAdmin = workspace.role !== "member";
	return (
		<SettingsPage
			title="Members"
			actions={
				isAdmin && (
					<Button onClick={() => invite.run()} disabled={invite.busy}>
						Create invite link
					</Button>
				)
			}
		>
			<ErrorNote>{error?.message ?? invite.error ?? remove.error}</ErrorNote>
			{!data && !error && <Loading />}
			{data && (
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Name</TableHead>
							<TableHead>Role</TableHead>
							<TableHead>
								<span className="sr-only">Actions</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data.members.map((member) => (
							<TableRow key={member.id}>
								<TableCell className="whitespace-normal">
									<div className="font-medium">{member.name}</div>
									<div className="break-all text-muted-foreground">{member.email}</div>
								</TableCell>
								<TableCell>
									<Badge variant="secondary">{member.role}</Badge>
								</TableCell>
								<TableCell className="text-right">
									{isAdmin && member.role !== "owner" && member.id !== me?.user.id && (
										<Button
											variant="outline"
											size="sm"
											disabled={remove.busy}
											onClick={() => remove.run(member.id)}
										>
											Remove
										</Button>
									)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
			<Dialog open={link !== ""} onOpenChange={() => setLink("")}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Invite link</DialogTitle>
						<DialogDescription>Anyone with this link can join for 7 days.</DialogDescription>
					</DialogHeader>
					<div className="flex gap-2">
						<Input readOnly value={link} aria-label="Invite link" />
						<Button onClick={copy}>Copy</Button>
					</div>
				</DialogContent>
			</Dialog>
		</SettingsPage>
	);
}
