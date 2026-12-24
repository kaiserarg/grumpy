import { useState } from "react";
import { toast } from "sonner";
import { ErrorNote, Loading, TextField } from "@/components/app";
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
import type { Invite, NewInvite } from "../../shared/members";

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
										<span className="min-w-0 break-all">{invite.email ?? "Invite link"}</span>
										<Badge variant="secondary">{invite.role}</Badge>
									</p>
									<p className="wrap-break-word text-muted-foreground">
										{invite.singleUse ? "Works once" : "Works for several people"}. Made by{" "}
										{invite.createdBy}, expires {expires}.
									</p>
								</div>
								<Button
									variant="outline"
									size="sm"
									disabled={revoke.busy}
									aria-label={
										invite.email
											? `Revoke the invite to ${invite.email}`
											: `Revoke the ${invite.role} link made by ${invite.createdBy}`
									}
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
				<DialogContent onCloseAutoFocus={() => document.getElementById("invite-people")?.focus()}>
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
	const [made, setMade] = useState<{ link: string; singleUse: boolean; sent?: string }>();
	const { run, busy, error } = useAction(async (form: Record<string, string>) => {
		const singleUse = form.singleUse === "on";
		const email = form.email?.trim() || undefined;
		const input = { role: form.role ?? "member", singleUse, email };
		const { token, emailed } = await api<NewInvite>("POST", path, input);
		setMade({
			link: `${location.origin}/join/${token}`,
			singleUse,
			sent:
				email &&
				(emailed
					? `We're sending it to ${email}.`
					: `This app can't send email yet, so send it to ${email} yourself.`),
		});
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
					<DialogDescription className="wrap-anywhere">
						{made.sent && `${made.sent} `}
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
				<DialogDescription>
					Make a link for whoever should join. You can copy it, and have it emailed.
				</DialogDescription>
			</DialogHeader>
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				<TextField
					label="Send it to (optional)"
					placeholder="name@example.com"
					name="email"
					type="email"
					autoComplete="off"
				/>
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
