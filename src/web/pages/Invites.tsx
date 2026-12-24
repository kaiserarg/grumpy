import { useState } from "react";
import { toast } from "sonner";
import { ErrorNote, Loading } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { fields, useAction, useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import type { Invite } from "../../shared/members";

/** The open invites, and the dialog that makes one. Only for admins. */
export function Invites({ creating, onClose }: { creating: boolean; onClose: () => void }) {
	const workspace = useWorkspace();
	const path = `/workspaces/${workspace.id}/invites`;
	const { data, error, reload } = useApi<{ invites: Invite[] }>(path);
	const revoke = useAction(async (id: string) => {
		await api("DELETE", `${path}/${id}`);
		await reload();
		toast.success("Invite revoked");
	});
	return (
		<section aria-labelledby="open-invites" className="space-y-3">
			<h3 id="open-invites" className="font-medium">
				Open invites
			</h3>
			<ErrorNote>{error?.message ?? revoke.error}</ErrorNote>
			{!data && !error && <Loading />}
			{data?.invites.length === 0 && (
				<p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
					No open invites.
				</p>
			)}
			{data && data.invites.length > 0 && (
				<ul className="divide-y rounded-lg border">
					{data.invites.map((invite) => {
						const expires = new Date(invite.expiresAt).toLocaleDateString(undefined, {
							dateStyle: "medium",
						});
						return (
							<li key={invite.id} className="flex items-center gap-3 p-3">
								<div className="min-w-0 flex-1 text-sm">
									<p className="flex flex-wrap items-center gap-2 font-medium">
										{invite.singleUse ? "For one person" : "For anyone with the link"}
										<Badge variant="secondary">{invite.role}</Badge>
									</p>
									<p className="wrap-break-word text-muted-foreground">
										Made by {invite.createdBy}, expires {expires}
									</p>
								</div>
								<Button
									variant="outline"
									size="sm"
									disabled={revoke.busy}
									aria-label={`Revoke the ${invite.role} invite made by ${invite.createdBy}`}
									onClick={() => revoke.run(invite.id)}
								>
									Revoke
								</Button>
							</li>
						);
					})}
				</ul>
			)}
			<Dialog open={creating} onOpenChange={onClose}>
				<DialogContent>
					<InviteForm path={path} canInviteAdmins={workspace.role === "owner"} onCreated={reload} />
				</DialogContent>
			</Dialog>
		</section>
	);
}

function InviteForm({
	path,
	canInviteAdmins,
	onCreated,
}: {
	path: string;
	canInviteAdmins: boolean;
	onCreated: () => Promise<void>;
}) {
	const [made, setMade] = useState<{ link: string; singleUse: boolean }>();
	const { run, busy, error } = useAction(async ({ role, singleUse }: Record<string, string>) => {
		const input = { role: role ?? "member", singleUse: singleUse === "on" };
		const { token } = await api<{ token: string }>("POST", path, input);
		setMade({ link: `${location.origin}/join/${token}`, singleUse: input.singleUse });
		await onCreated();
	});
	const copy = useAction(async (link: string) => {
		await navigator.clipboard.writeText(link).catch(() => {
			throw new Error("Couldn't copy. Select the link and copy it yourself.");
		});
		toast.success("Link copied");
	});
	if (made) {
		return (
			<>
				<DialogHeader>
					<DialogTitle>Invite link</DialogTitle>
					<DialogDescription>
						{made.singleUse
							? "One person can join with this link in the next 7 days."
							: "Anyone with this link can join in the next 7 days."}{" "}
						Copy it now: it isn't shown again.
					</DialogDescription>
				</DialogHeader>
				<div className="flex gap-2">
					<Input
						readOnly
						autoFocus
						value={made.link}
						aria-label="Invite link"
						onFocus={(e) => e.target.select()}
					/>
					<Button onClick={() => copy.run(made.link)}>Copy</Button>
				</div>
				<ErrorNote>{copy.error}</ErrorNote>
			</>
		);
	}
	return (
		<>
			<DialogHeader>
				<DialogTitle>Invite people</DialogTitle>
				<DialogDescription>Make a link and send it to whoever should join.</DialogDescription>
			</DialogHeader>
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				{canInviteAdmins && (
					<Field>
						<FieldLabel htmlFor="role">Role</FieldLabel>
						<NativeSelect id="role" name="role" defaultValue="member" className="w-full">
							<NativeSelectOption value="member">Member</NativeSelectOption>
							<NativeSelectOption value="admin">Admin</NativeSelectOption>
						</NativeSelect>
						<FieldDescription>
							Admins can also invite and remove members and change the workspace's settings.
						</FieldDescription>
					</Field>
				)}
				<Field orientation="horizontal">
					<FieldContent>
						<FieldLabel htmlFor="singleUse">Works once</FieldLabel>
						<FieldDescription>Turn off to let several people join with it.</FieldDescription>
					</FieldContent>
					<Switch id="singleUse" name="singleUse" defaultChecked />
				</Field>
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Create link
				</Button>
			</form>
		</>
	);
}
