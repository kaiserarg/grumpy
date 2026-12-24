import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { ErrorNote, Loading } from "@/components/app";
import { Confirm } from "@/components/Confirm";
import { SettingsPage } from "@/components/SettingsLayout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import { useMe, useWorkspace } from "@/lib/me";
import { type PlanId, planById } from "../../shared/plans";
import type { Member } from "../../shared/schemas";
import { Invites } from "./Invites";

/** How many people fit in the list before finding one takes a search. */
const SEARCH_FROM = 10;

export function Members() {
	const workspace = useWorkspace();
	const { me, reload: reloadMe } = useMe();
	const path = `/workspaces/${workspace.id}`;
	const { data, error, reload } = useApi<{ members: Member[]; plan: PlanId }>(`${path}/members`);
	const [inviting, setInviting] = useState(false);
	const [asking, setAsking] = useState<{ what: "remove" | "owner"; member: Member }>();
	const [query, setQuery] = useState("");
	const isOwner = workspace.role === "owner";
	const isAdmin = workspace.role !== "member";
	const setRole = useAction(async (member: Member, role: "admin" | "member") => {
		await api("PATCH", `${path}/members/${member.id}`, { role });
		await reload();
		toast.success(`${member.name} is now ${role === "admin" ? "an admin" : "a member"}`);
	});
	const remove = async (member: Member) => {
		await api("DELETE", `${path}/members/${member.id}`);
		await reload();
		toast.success(`${member.name} was removed`);
	};
	const handOver = async (member: Member) => {
		await api("PUT", `${path}/owner`, { userId: member.id });
		await Promise.all([reload(), reloadMe()]);
		toast.success(`${member.name} is now the owner`);
	};
	const plan = planById(data?.plan);
	const isFull = data !== undefined && data.members.length >= plan.limits.members;
	const search = query.trim().toLowerCase();
	const shown = data?.members.filter((member) =>
		`${member.name} ${member.email}`.toLowerCase().includes(search),
	);
	const canChange = (member: Member) =>
		member.id !== me?.user.id && (isOwner || (isAdmin && member.role === "member"));
	return (
		<SettingsPage
			title="Members"
			description={`People who can open ${workspace.name}.`}
			actions={
				isAdmin && (
					<Button id="invite-people" onClick={() => setInviting(true)}>
						Invite people
					</Button>
				)
			}
		>
			<ErrorNote>{error?.message ?? setRole.error}</ErrorNote>
			{!data && !error && <Loading />}
			{isFull && isAdmin && (
				<Alert>
					<AlertTitle>No room for more people</AlertTitle>
					<AlertDescription>
						The {plan.name} plan allows {plan.limits.members} members.{" "}
						{isOwner ? (
							<Link to={`/w/${workspace.id}/settings/billing`}>See the other plans</Link>
						) : (
							"The workspace's owner can change the plan."
						)}
					</AlertDescription>
				</Alert>
			)}
			{data && data.members.length > SEARCH_FROM && (
				<div className="space-y-2">
					<Input
						type="search"
						aria-label="Search members"
						placeholder="Search by name or email"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
					<p role="status" className="text-sm text-muted-foreground">
						{search ? `${shown?.length} of ${data.members.length}` : data.members.length} members
					</p>
				</div>
			)}
			{data && shown?.length === 0 && (
				<p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
					Nobody here is called “{query.trim()}”.
				</p>
			)}
			{shown && shown.length > 0 && (
				<ul aria-label="Members" className="divide-y rounded-lg border">
					{shown.map((member) => (
						<li key={member.id} className="flex min-h-15 items-center gap-3 p-3 text-sm">
							<div className="min-w-0 flex-1">
								<p className="truncate font-medium">
									{member.name}
									{member.id === me?.user.id && (
										<span className="font-normal text-muted-foreground"> (you)</span>
									)}
								</p>
								<p className="truncate text-muted-foreground">{member.email}</p>
							</div>
							<Badge variant="secondary">{member.role}</Badge>
							{canChange(member) ? (
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<Button
											id={`change-${member.id}`}
											variant="ghost"
											size="icon"
											aria-label={`Change ${member.name}`}
										>
											<MoreHorizontal />
										</Button>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" className="w-44">
										{isOwner && (
											<>
												<DropdownMenuItem
													onSelect={() =>
														setRole.run(member, member.role === "admin" ? "member" : "admin")
													}
												>
													{member.role === "admin" ? "Make member" : "Make admin"}
												</DropdownMenuItem>
												<DropdownMenuItem onSelect={() => setAsking({ what: "owner", member })}>
													Make owner…
												</DropdownMenuItem>
												<DropdownMenuSeparator />
											</>
										)}
										<DropdownMenuItem
											variant="destructive"
											onSelect={() => setAsking({ what: "remove", member })}
										>
											Remove…
										</DropdownMenuItem>
									</DropdownMenuContent>
								</DropdownMenu>
							) : (
								isAdmin && <span className="size-8 shrink-0" />
							)}
						</li>
					))}
				</ul>
			)}
			{isAdmin && <Invites creating={inviting} onClose={() => setInviting(false)} />}
			{asking?.what === "remove" && (
				<Confirm
					title={`Remove ${asking.member.name}?`}
					description={`They can't open ${workspace.name} any more, unless someone invites them again.`}
					action="Remove"
					onConfirm={() => remove(asking.member)}
					onClose={() => setAsking(undefined)}
					returnTo={`change-${asking.member.id}`}
				/>
			)}
			{asking?.what === "owner" && (
				<Confirm
					title={`Make ${asking.member.name} the owner?`}
					description="You become an admin. Only the new owner can undo this."
					action="Make owner"
					onConfirm={() => handOver(asking.member)}
					onClose={() => setAsking(undefined)}
					returnTo={`change-${asking.member.id}`}
				/>
			)}
		</SettingsPage>
	);
}
