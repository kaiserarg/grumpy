import { formatDistanceToNow } from "date-fns";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { ErrorNote, Loading, TextField } from "@/components/app";
import { DownloadCard } from "@/components/DownloadCard";
import { SettingsPage } from "@/components/SettingsLayout";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { api } from "@/lib/api";
import { fields, useAction, useApi } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import type { Session } from "../../shared/account";

export function Profile() {
	const { me } = useMe();
	return (
		<SettingsPage title="Profile">
			<NameCard key={`name ${me?.user.name}`} />
			<EmailCard key={`email ${me?.user.email}`} />
			<DownloadCard
				title="Your data"
				description="A JSON file with your profile, workspaces, devices, invites and activity."
				path="/account/export"
				file="my-data.json"
			/>
			<DeleteCard />
		</SettingsPage>
	);
}

function NameCard() {
	const { me, reload } = useMe();
	const { run, busy, error } = useAction(async (input: object) => {
		await api("PATCH", "/account", input);
		await reload();
		toast.success("Name saved");
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle>Name</CardTitle>
				<CardDescription>People in your workspaces see it.</CardDescription>
			</CardHeader>
			<CardContent>
				<form onSubmit={(e) => run(fields(e))} className="max-w-sm space-y-4">
					<TextField
						label="Your name"
						name="name"
						autoComplete="name"
						defaultValue={me?.user.name}
						maxLength={80}
						required
					/>
					<ErrorNote>{error}</ErrorNote>
					<Button type="submit" disabled={busy}>
						Save name
					</Button>
				</form>
			</CardContent>
		</Card>
	);
}

function EmailCard() {
	const { me, reload } = useMe();
	const { run, busy, error } = useAction(async (input: object) => {
		await api("PUT", "/account/email", input);
		await reload();
		toast.success("Email changed");
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle>Email</CardTitle>
				<CardDescription className="wrap-anywhere">
					You sign in with {me?.user.email}.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form onSubmit={(e) => run(fields(e))} className="max-w-sm space-y-4">
					<TextField label="New email" name="email" type="email" autoComplete="email" required />
					<TextField
						label="Password"
						name="password"
						type="password"
						autoComplete="current-password"
						required
					/>
					<ErrorNote>{error}</ErrorNote>
					<Button type="submit" disabled={busy}>
						Change email
					</Button>
				</form>
			</CardContent>
		</Card>
	);
}

function DeleteCard() {
	const { reload } = useMe();
	const navigate = useNavigate();
	const { run, busy, error, clear } = useAction(async (input: object) => {
		await api("DELETE", "/account", input);
		navigate("/");
		await reload();
		toast.success("Your account is deleted");
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle>Delete account</CardTitle>
				<CardDescription>
					Deletes your account and every workspace that only you are in. This can't be undone.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<AlertDialog onOpenChange={clear}>
					<AlertDialogTrigger asChild>
						<Button variant="destructive">Delete account</Button>
					</AlertDialogTrigger>
					<AlertDialogContent>
						<form onSubmit={(e) => run(fields(e))} className="space-y-4">
							<AlertDialogHeader>
								<AlertDialogTitle>Delete your account?</AlertDialogTitle>
								<AlertDialogDescription>
									Your account and the workspaces only you are in will be gone for good.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<TextField
								label="Password"
								name="password"
								type="password"
								autoComplete="current-password"
								required
							/>
							<ErrorNote>{error}</ErrorNote>
							<AlertDialogFooter>
								<AlertDialogCancel type="button">Cancel</AlertDialogCancel>
								<Button type="submit" variant="destructive" disabled={busy}>
									Delete for good
								</Button>
							</AlertDialogFooter>
						</form>
					</AlertDialogContent>
				</AlertDialog>
			</CardContent>
		</Card>
	);
}

export function Security() {
	const sessions = useApi<{ sessions: Session[] }>("/account/sessions");
	return (
		<SettingsPage title="Security">
			<PasswordCard onChanged={sessions.reload} />
			<SessionsCard {...sessions} />
		</SettingsPage>
	);
}

function PasswordCard({ onChanged }: { onChanged: () => Promise<void> }) {
	const [changes, setChanges] = useState(0);
	const { run, busy, error } = useAction(async (input: object) => {
		await api("PUT", "/account/password", input);
		setChanges((n) => n + 1);
		toast.success("Password changed. Your other devices are signed out.");
		await onChanged();
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle>Password</CardTitle>
				<CardDescription>Changing it signs out your other devices.</CardDescription>
			</CardHeader>
			<CardContent>
				<form key={changes} onSubmit={(e) => run(fields(e))} className="max-w-sm space-y-4">
					<TextField
						label="Current password"
						name="current"
						type="password"
						autoComplete="current-password"
						required
					/>
					<TextField
						label="New password"
						hint="10 characters or more"
						name="password"
						type="password"
						autoComplete="new-password"
						minLength={10}
						required
					/>
					<ErrorNote>{error}</ErrorNote>
					<Button type="submit" disabled={busy}>
						Change password
					</Button>
				</form>
			</CardContent>
		</Card>
	);
}

function SessionsCard({
	data,
	error,
	reload,
}: {
	data?: { sessions: Session[] };
	error?: Error;
	reload: () => Promise<void>;
}) {
	const signOut = useAction(async (path: string) => {
		await api("DELETE", path).finally(reload);
		toast.success("Signed out");
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle>Where you're signed in</CardTitle>
				<CardDescription>Sign out any device you don't recognize.</CardDescription>
				{data && data.sessions.length > 1 && (
					<CardAction>
						<Button
							variant="outline"
							size="sm"
							disabled={signOut.busy}
							onClick={() => signOut.run("/account/sessions")}
						>
							Sign out all others
						</Button>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="space-y-4">
				<ErrorNote>{error?.message ?? signOut.error}</ErrorNote>
				{!data && !error && <Loading />}
				<ul className="divide-y">
					{data?.sessions.map((session) => (
						<li key={session.id} className="flex min-h-14 items-center gap-3 py-2">
							<div className="min-w-0 flex-1">
								<p className="text-sm font-medium">{session.device}</p>
								<p className="text-sm text-muted-foreground">
									{session.current
										? `Signed in ${ago(session.createdAt)}`
										: `Last seen ${ago(session.lastSeenAt)}`}
								</p>
							</div>
							{session.current ? (
								<Badge variant="secondary">This device</Badge>
							) : (
								<Button
									variant="outline"
									size="sm"
									aria-label={`Sign out ${session.device}`}
									disabled={signOut.busy}
									onClick={() => signOut.run(`/account/sessions/${session.id}`)}
								>
									Sign out
								</Button>
							)}
						</li>
					))}
				</ul>
			</CardContent>
		</Card>
	);
}

const ago = (time: number) => formatDistanceToNow(time, { addSuffix: true });
