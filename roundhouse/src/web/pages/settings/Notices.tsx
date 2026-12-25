import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import type { NoticeChoice, NoticeState, PushKind, Sent } from "../../../shared/notices.ts";
import { addressProblem } from "../../../shared/push.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { ago } from "../../lib/words.ts";
import { Button, Field, Lamp, Loading, Problem, Section, Select, say } from "../../ui/index.tsx";
import { Row, Rows, SwitchRow } from "./Row.tsx";
import { sayProblem } from "./use.ts";

const key = ["notices"];
const kinds: Record<PushKind, { label: string; note: string; placeholder: string; help: string }> = {
	ntfy: {
		label: "ntfy",
		note: "An app for phones, no account needed",
		placeholder: "https://ntfy.sh/a-name-nobody-guesses",
		help: "Subscribe to the same topic in the ntfy app. Anyone who knows the topic can read it, so choose a long one.",
	},
	slack: {
		label: "Slack or Mattermost",
		note: "An incoming webhook",
		placeholder: "https://hooks.slack.com/services/…",
		help: "The address of an incoming webhook.",
	},
	discord: {
		label: "Discord",
		note: "A channel's webhook",
		placeholder: "https://discord.com/api/webhooks/…",
		help: "In the channel's settings, under Integrations.",
	},
};
const put = (state: NoticeState) => queries.setQueryData(key, state);

export default function Notices() {
	const { data, isError, error, refetch } = useLive(key, ["notices"], () => read(api.notices.$get()));
	const choose = useMutation({
		mutationFn: (json: NoticeChoice) => read(api.notices.choice.$put({ json })),
		onMutate: (choice) => {
			if (data) put({ ...data, choice });
		},
		onSuccess: put,
		onError: (problem) => {
			sayProblem(problem);
			void refetch();
		},
	});
	const test = useMutation({
		mutationFn: () => read(api.notices.try.$post()),
		onSuccess: (state) => {
			put(state);
			const wrong = [
				state.choice.here && !state.hereMissing && state.hereSent?.problem,
				state.push?.sent?.problem,
			].filter(Boolean);
			say(wrong.length ? String(wrong[0]) : "Sent.");
		},
		onError: sayProblem,
	});
	if (isError) return <Problem error={error} retry={refetch} />;
	if (!data) return <Loading />;
	const { choice, hereMissing } = data;
	const toggle = (name: keyof NoticeChoice) => (on: boolean) => choose.mutate({ ...choice, [name]: on });
	const nowhere = !data.push && (!choice.here || !!hereMissing);
	return (
		<div className="grid gap-9">
			<Section title="When" note="So that you can leave. Several things at once come as one notice.">
				<Rows className="border-t [&>:first-child]:pt-4">
					<SwitchRow
						name="A task needs you"
						about="To look at, stuck, or with a command to allow."
						on={choice.needs}
						onChange={toggle("needs")}
					/>
					<SwitchRow name="Agents have nothing left to do" on={choice.done} onChange={toggle("done")} />
					<SwitchRow name="A limit is used up" on={choice.limits} onChange={toggle("limits")} />
				</Rows>
			</Section>
			<Section
				title="Where"
				note={nowhere ? "There is no place to send one to yet." : "Every place that is on gets each notice."}
				tools={
					<Button small isDisabled={nowhere || test.isPending} onPress={() => test.mutate()}>
						Send a notice
					</Button>
				}
			>
				<Rows className="border-t [&>:first-child]:pt-4">
					<SwitchRow
						name="On this machine"
						about="As the system's own notifications, also when no page is open."
						on={choice.here && !hereMissing}
						disabled={!!hereMissing}
						onChange={toggle("here")}
					>
						{hereMissing ? (
							<Lamp state="idle">{hereMissing}</Lamp>
						) : (
							choice.here && <Last sent={data.hereSent} />
						)}
					</SwitchRow>
					<Row
						inner
						name="On your phone or in a chat"
						about="What goes out is the name of the project, the title of the task and what it needs, and for a limit its name and amount. No code, and nothing of what an agent said."
					>
						{data.push ? (
							<div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
								<div className="grid min-w-0 gap-1">
									<p>
										{kinds[data.push.kind].label}, at <code>{data.push.host}</code>
									</p>
									<Last sent={data.push.sent} />
								</div>
								<Button onPress={() => void read(api.notices.push.$delete()).then(put).catch(sayProblem)}>
									Remove the address
								</Button>
							</div>
						) : (
							<Address />
						)}
					</Row>
				</Rows>
			</Section>
		</div>
	);
}

function Last({ sent }: { sent: Sent | null }) {
	if (!sent) return null;
	return sent.problem ? (
		<Lamp state="look">
			The last one didn't arrive, {ago(sent.at)}: {sent.problem}
		</Lamp>
	) : (
		<Lamp state="go">The last one was sent {ago(sent.at)}</Lamp>
	);
}

function Address() {
	const [kind, setKind] = useState<PushKind>("ntfy");
	const [address, setAddress] = useState("");
	const to = { kind, address: address.trim() };
	const save = useMutation({
		mutationFn: async () => {
			const problem = addressProblem(to);
			if (problem) throw new Error(problem);
			return read(api.notices.push.$put({ json: to }));
		},
		onSuccess: put,
	});
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (to.address) save.mutate();
	};
	return (
		<form
			className="grid items-start gap-4 @xl:grid-cols-[13rem_minmax(0,1fr)_auto]"
			onSubmit={submit}
			noValidate
		>
			<Select<PushKind>
				label="Service"
				value={kind}
				options={(Object.keys(kinds) as PushKind[]).map((id) => ({
					id,
					label: kinds[id].label,
					note: kinds[id].note,
				}))}
				onChange={(next) => {
					setKind(next);
					save.reset();
				}}
			/>
			<Field
				label="Address"
				mono
				value={address}
				onChange={(text) => {
					setAddress(text);
					save.reset();
				}}
				placeholder={kinds[kind].placeholder}
				help={kinds[kind].help}
				spellCheck="false"
				autoComplete="off"
				wrong={save.isError ? save.error.message : undefined}
			/>
			<Button type="submit" className="justify-self-end @xl:mt-5" isDisabled={!to.address || save.isPending}>
				Save address
			</Button>
		</form>
	);
}
