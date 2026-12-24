import { useId, useState } from "react";
import { ErrorNote, Loading, TextField } from "@/components/app";
import { Heading } from "@/components/Heading";
import { Site } from "@/components/Site";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { fields, useAction } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { MESSAGE_LENGTH } from "../../shared/support";

export function Contact() {
	const { me, loading } = useMe();
	const [answerTo, setAnswerTo] = useState("");
	const textId = useId();
	const { run, busy, error } = useAction(async (input: object) => {
		const sent = await api<{ answerTo: string }>("POST", "/support", input);
		setAnswerTo(sent.answerTo);
	});
	return (
		<Site title="Contact">
			<div className="max-w-lg pt-12 md:pt-20">
				<Heading className="text-3xl font-semibold tracking-tight">Contact</Heading>
				{loading && <Loading />}
				{!loading && !answerTo && (
					<>
						<p className="mt-3 text-muted-foreground">
							Ask a question, report a problem, or get help with signing in.
						</p>
						<form onSubmit={(e) => run(fields(e))} className="mt-8 space-y-4">
							{!me && (
								<TextField
									label="Your email"
									hint="So we can answer."
									name="email"
									type="email"
									autoComplete="email"
									required
								/>
							)}
							<Field>
								<FieldLabel htmlFor={textId}>Message</FieldLabel>
								<Textarea
									id={textId}
									name="text"
									rows={7}
									maxLength={MESSAGE_LENGTH}
									className="min-h-40"
									required
								/>
							</Field>
							{me && (
								<p className="wrap-anywhere text-sm text-muted-foreground">
									The answer goes to {me.user.email}.
								</p>
							)}
							<ErrorNote>{error}</ErrorNote>
							<Button type="submit" disabled={busy}>
								Send message
							</Button>
						</form>
					</>
				)}
				<div role="status" className="wrap-anywhere mt-3 empty:hidden">
					{answerTo && (
						<>
							<p>Your message is in. The answer goes to {answerTo}.</p>
							<Button variant="outline" className="mt-6" onClick={() => setAnswerTo("")}>
								Write another
							</Button>
						</>
					)}
				</div>
			</div>
		</Site>
	);
}
