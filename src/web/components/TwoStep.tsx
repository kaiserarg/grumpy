import { useMemo, useState } from "react";
import { toast } from "sonner";
import { encode } from "uqr";
import { ErrorNote, Loading, TextField } from "@/components/app";
import { Confirm } from "@/components/Confirm";
import { SettingsSection } from "@/components/SettingsLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { fields, useAction, useApi } from "@/lib/hooks";
import type { TwoStep as State, TwoStepSetup } from "../../shared/two-step";

const PATH = "/account/two-step";
/** The section's first button. It gets the focus when a dialog here closes. */
const FOCUS = "two-step-button";
const giveFocusBack = () => document.getElementById(FOCUS)?.focus();
type Codes = { codes: string[] };

/** Turning the authenticator app on and off, under Account > Security. */
export function TwoStep() {
	const { data, error, reload } = useApi<State>(PATH);
	const [asking, setAsking] = useState<"on" | "off" | "codes">();
	const [setup, setSetup] = useState<TwoStepSetup>();
	const [codes, setCodes] = useState<string[]>();

	const start = async (input: object) => setSetup(await api<TwoStepSetup>("POST", PATH, input));
	const turnOff = async (input: object) => {
		await api("DELETE", PATH, input);
		await reload();
		toast.success("Two-step sign-in is off");
	};
	const renew = async (input: object) => {
		setCodes((await api<Codes>("POST", `${PATH}/codes`, input)).codes);
		await reload();
	};
	return (
		<SettingsSection
			title={
				<span className="flex items-center gap-2">
					Two-step sign-in
					{data && <Badge variant="secondary">{data.enabled ? "On" : "Off"}</Badge>}
				</span>
			}
			description="Asks for a code from an app on your phone, so your password alone isn't enough."
		>
			<ErrorNote>{error?.message}</ErrorNote>
			{!data && !error && <Loading />}
			{data?.enabled && (
				<p className="text-sm">
					You have {data.codesLeft} recovery {data.codesLeft === 1 ? "code" : "codes"} left, for
					when you don't have your phone.
				</p>
			)}
			{data && (
				<div className="flex flex-wrap gap-2">
					{data.enabled ? (
						<>
							<Button id={FOCUS} variant="outline" onClick={() => setAsking("codes")}>
								Make new recovery codes…
							</Button>
							<Button variant="outline" onClick={() => setAsking("off")}>
								Turn off…
							</Button>
						</>
					) : (
						<Button id={FOCUS} onClick={() => setAsking("on")}>
							Turn on…
						</Button>
					)}
				</div>
			)}
			{asking && (
				<Confirm
					{...QUESTIONS[asking]}
					destructive={asking === "off"}
					onConfirm={{ on: start, off: turnOff, codes: renew }[asking]}
					onClose={() => setAsking(undefined)}
					returnTo={FOCUS}
				>
					<TextField
						label="Password"
						name="password"
						type="password"
						autoComplete="current-password"
						required
					/>
				</Confirm>
			)}
			{setup && (
				<Connect
					setup={setup}
					onDone={async (made) => {
						setSetup(undefined);
						setCodes(made);
						await reload();
					}}
					onClose={() => setSetup(undefined)}
				/>
			)}
			{codes && <RecoveryCodes codes={codes} onClose={() => setCodes(undefined)} />}
		</SettingsSection>
	);
}

const QUESTIONS = {
	on: {
		title: "Turn on two-step sign-in?",
		description:
			"You need an authenticator app, such as Google Authenticator, 1Password or Apple's Passwords.",
		action: "Continue",
	},
	off: {
		title: "Turn off two-step sign-in?",
		description: "Anyone who has your password can then sign in. Your recovery codes stop working.",
		action: "Turn off",
	},
	codes: {
		title: "Make new recovery codes?",
		description: "The ones you have now stop working.",
		action: "Make new codes",
	},
};

function Connect({
	setup,
	onDone,
	onClose,
}: {
	setup: TwoStepSetup;
	onDone: (codes: string[]) => Promise<void>;
	onClose: () => void;
}) {
	const { run, busy, error } = useAction(async (input: object) => {
		const { codes } = await api<Codes>("POST", `${PATH}/confirm`, input);
		await onDone(codes);
	});
	return (
		<Dialog open onOpenChange={onClose}>
			<DialogContent className="max-h-svh overflow-y-auto" onCloseAutoFocus={giveFocusBack}>
				<form onSubmit={(e) => run(fields(e))} className="grid min-w-0 gap-4">
					<DialogHeader>
						<DialogTitle>Connect your app</DialogTitle>
						<DialogDescription>
							Scan this with your authenticator app, then enter the 6 digits it shows.
						</DialogDescription>
					</DialogHeader>
					<QrCode text={setup.uri} />
					<div className="text-sm">
						<p className="text-muted-foreground">Can't scan it? Enter this key in the app:</p>
						<p className="mt-1 font-mono wrap-anywhere select-all">
							{setup.secret.match(/.{4}/g)?.join(" ")}
						</p>
					</div>
					<TextField
						label="Code from the app"
						name="code"
						inputMode="numeric"
						autoComplete="one-time-code"
						maxLength={7}
						required
					/>
					<ErrorNote>{error}</ErrorNote>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={busy}>
							Turn on
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** Black on white in the dark theme too, because many phones can't read it the other way round. */
function QrCode({ text }: { text: string }) {
	const { size, path } = useMemo(() => {
		const { data, size } = encode(text, { border: 2 });
		const cells = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")));
		return { size, path: cells.join("") };
	}, [text]);
	return (
		<svg
			role="img"
			aria-label="QR code for your authenticator app. The key below does the same."
			viewBox={`0 0 ${size} ${size}`}
			shapeRendering="crispEdges"
			className="mx-auto size-48 rounded-lg border bg-white"
		>
			<path d={path} fill="black" />
		</svg>
	);
}

function RecoveryCodes({ codes, onClose }: { codes: string[]; onClose: () => void }) {
	const text = codes.join("\n");
	const copy = async () => {
		await navigator.clipboard.writeText(text);
		toast.success("Codes copied");
	};
	return (
		// Only the button closes this, because the codes are never shown again.
		<Dialog open>
			<DialogContent
				showCloseButton={false}
				className="max-h-svh overflow-y-auto"
				onCloseAutoFocus={giveFocusBack}
			>
				<DialogHeader>
					<DialogTitle>Save your recovery codes</DialogTitle>
					<DialogDescription>
						Without your phone, each of these signs you in once. Keep them somewhere other than your
						phone. You won't see them again.
					</DialogDescription>
				</DialogHeader>
				<ul
					aria-label="Recovery codes"
					className="grid gap-x-4 gap-y-1 rounded-lg border p-3 font-mono text-sm sm:grid-cols-2"
				>
					{codes.map((code) => (
						<li key={code}>{code}</li>
					))}
				</ul>
				<DialogFooter>
					<Button variant="outline" onClick={copy}>
						Copy
					</Button>
					<Button variant="outline" asChild>
						<a
							href={`data:text/plain;charset=utf-8,${encodeURIComponent(`${text}\n`)}`}
							download="recovery-codes.txt"
						>
							Download
						</a>
					</Button>
					<Button onClick={onClose}>I've saved them</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
