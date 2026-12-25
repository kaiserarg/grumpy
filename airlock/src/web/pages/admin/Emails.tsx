import { useParams } from "react-router";
import { ErrorNote, Loading } from "@/components/app";
import { SettingsPage } from "@/components/SettingsLayout";
import { Badge } from "@/components/ui/badge";
import { useApi } from "@/lib/hooks";
import type { Email, EmailDetails } from "../../../shared/admin";
import { Fact, Facts, PagedList, RowLink, ShowOnly, When } from "./parts";

function Status({ status }: { status: Email["status"] }) {
	if (status === "failed") return <Badge variant="destructive">Failed</Badge>;
	return <Badge variant="secondary">{status === "sent" ? "Sent" : "Waiting"}</Badge>;
}

export function Emails() {
	return (
		<SettingsPage
			title="Emails"
			description="What the app has written to people. Messages wait here while no email provider is set up."
		>
			<ShowOnly
				label="Show only"
				options={{ waiting: "Waiting", sent: "Sent", failed: "Failed" }}
			/>
			<PagedList<Email> path="/admin/emails" label="Emails" empty="No emails yet">
				{(email) => (
					<RowLink
						to={`/admin/emails/${email.id}`}
						title={email.subject}
						detail={email.to}
						end={
							<>
								<span className="hidden sm:inline">
									<When at={email.createdAt} time />
								</span>
								<Status status={email.status} />
							</>
						}
					/>
				)}
			</PagedList>
		</SettingsPage>
	);
}

export function EmailPage() {
	const { id } = useParams();
	const { data: email, error } = useApi<EmailDetails>(`/admin/emails/${id}`);
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!email) return <Loading />;
	return (
		<SettingsPage title={email.subject}>
			<Facts>
				<Fact name="To">{email.to}</Fact>
				<Fact name="Status">
					<Status status={email.status} />
				</Fact>
				<Fact name="Written">
					<When at={email.createdAt} time />
				</Fact>
				{email.sentAt && (
					<Fact name="Sent">
						<When at={email.sentAt} time />
					</Fact>
				)}
				{email.error && <Fact name="Last problem">{email.error}</Fact>}
			</Facts>
			<p className="rounded-lg border p-4 text-sm whitespace-pre-wrap wrap-anywhere">
				{email.text}
			</p>
		</SettingsPage>
	);
}
