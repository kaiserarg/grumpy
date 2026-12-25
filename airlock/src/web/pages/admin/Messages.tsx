import { Link, useParams } from "react-router";
import { ErrorNote, Loading } from "@/components/app";
import { SettingsPage } from "@/components/SettingsLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import type { SupportMessage } from "../../../shared/admin";
import { Fact, Facts, PagedList, RowLink, When } from "./parts";

const Status = ({ message }: { message: SupportMessage }) =>
	message.doneAt ? <Badge variant="secondary">Done</Badge> : <Badge>Open</Badge>;

export function Messages() {
	return (
		<SettingsPage title="Messages" description="What people wrote on the contact page.">
			<PagedList<SupportMessage> path="/admin/messages" label="Messages" empty="No messages yet">
				{(message) => (
					<RowLink
						to={`/admin/messages/${message.id}`}
						title={message.text}
						detail={message.email}
						end={
							<>
								<span className="hidden sm:inline">
									<When at={message.createdAt} time />
								</span>
								<Status message={message} />
							</>
						}
					/>
				)}
			</PagedList>
		</SettingsPage>
	);
}

export function MessagePage() {
	const { id } = useParams();
	const { data: message, error, reload } = useApi<SupportMessage>(`/admin/messages/${id}`);
	const change = useAction(async (to: "done" | "reopen") => {
		await api("POST", `/admin/messages/${id}/${to}`);
		await reload();
	});
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!message) return <Loading />;
	return (
		<SettingsPage title="Message">
			<Facts>
				<Fact name="From">
					{message.userId ? (
						<Link to={`/admin/people/${message.userId}`} className="underline">
							{message.email}
						</Link>
					) : (
						message.email
					)}
				</Fact>
				<Fact name="Status">
					<Status message={message} />
				</Fact>
				<Fact name="Written">
					<When at={message.createdAt} time />
				</Fact>
			</Facts>
			{!message.userId && (
				<p className="text-sm text-muted-foreground">
					The writer wasn't signed in, so nobody has checked that this is their address. Send links
					and answers only to that address, never to another one they give you.
				</p>
			)}
			<p className="rounded-lg border p-4 text-sm whitespace-pre-wrap wrap-anywhere">
				{message.text}
			</p>
			<ErrorNote>{change.error}</ErrorNote>
			<div className="flex flex-wrap gap-2">
				<Button asChild>
					<a
						href={`mailto:${encodeURIComponent(message.email).replace("%40", "@")}?subject=Your%20message`}
					>
						Answer by email
					</a>
				</Button>
				<Button
					variant="outline"
					disabled={change.busy}
					onClick={() => change.run(message.doneAt ? "reopen" : "done")}
				>
					{message.doneAt ? "Reopen" : "Mark as done"}
				</Button>
			</div>
		</SettingsPage>
	);
}
