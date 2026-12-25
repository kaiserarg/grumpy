import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import type { NoticeChoice, NoticeState, PushKind, Sent } from "../../../shared/notices.ts";
import { addressProblem } from "../../../shared/push.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { ago } from "../../lib/words.ts";
import { Button, Field, Lamp, Problem, Select, Switch, say } from "../../ui/index.tsx";
import { Row } from "./Row.tsx";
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
	if (!data) return <div aria-busy="true" />;
	const { choice, hereMissing } = data;
	const toggle = (name: keyof NoticeChoice) => (on: boolean) => choose.mutate({ ...choice, [name]: on });
	const nowhere = !data.push && (!choice.here || !!hereMissing);
	return (
		<div className="settings-rows">
			<Row name="When" about="So that you can leave. Several things at once come as one notice.">
				<Switch on={choice.needs} onChange={toggle("needs")}>
					A task needs you: to look at, stuck, or with a command to allow
				</Switch>
				<Switch on={choice.done} onChange={toggle("done")}>
					Agents have nothing left to do
				</Switch>
				<Switch on={choice.limits} onChange={toggle("limits")}>
					A limit is used up
				</Switch>
			</Row>
			<Row name="On this machine" about="As the system's own notifications, also when no page is open.">
				<Switch on={choice.here && !hereMissing} disabled={!!hereMissing} onChange={toggle("here")}>
					Show them here
				</Switch>
				{hereMissing ? <p className="quiet">{hereMissing}</p> : choice.here && <Last sent={data.hereSent} />}
			</Row>
			<Row
				name="Somewhere else"
				about="To your phone or a chat. What goes out is the name of the project, the title of the task and what it needs, and for a limit its name and amount. No code, and nothing of what an agent said."
			>
				{data.push ? (
					<>
						<p>
							{kinds[data.push.kind].label}, at <code>{data.push.host}</code>
						</p>
						<Last sent={data.push.sent} />
						<Button onPress={() => void read(api.notices.push.$delete()).then(put).catch(sayProblem)}>
							Remove the address
						</Button>
					</>
				) : (
					<Address />
				)}
			</Row>
			<Row name="Try it" about="Sends one now to every place that is on.">
				<Button isDisabled={nowhere || test.isPending} onPress={() => test.mutate()}>
					Send a notice
				</Button>
				{nowhere && <p className="quiet">There is no place to send one to yet.</p>}
			</Row>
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
		<form className="settings-form settings-address" onSubmit={submit} noValidate>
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
			<Button type="submit" isDisabled={!to.address || save.isPending}>
				Save address
			</Button>
		</form>
	);
}
