import { type ReactNode, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { ErrorNote, Loading, TextField } from "@/components/app";
import { Heading } from "@/components/Heading";
import { Button } from "@/components/ui/button";
import { product } from "@/content";
import { api, signOut } from "@/lib/api";
import { fields, useAction, useApi } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { useTitle } from "@/lib/page";
import { quietLink } from "@/lib/utils";
import { returnPath } from "../../shared/paths";
import type { SignIn } from "../../shared/two-step";

/** One narrow column under the product's name, for signing in and other pages outside the app. */
export function Narrow({ title, children }: { title: string; children: ReactNode }) {
	useTitle(title);
	return (
		<div className="mx-auto flex min-h-svh max-w-5xl flex-col px-4 md:px-8">
			<header className="flex h-16 items-center">
				<Link to="/" className={`${quietLink} truncate font-semibold tracking-tight`}>
					{product.name}
				</Link>
			</header>
			<main className="mx-auto w-full max-w-sm flex-1 py-12 md:py-24">
				<Heading className="mb-8 text-2xl font-semibold tracking-tight text-balance">
					{title}
				</Heading>
				{children}
			</main>
			<footer className="flex justify-center gap-6 py-6 text-sm text-muted-foreground">
				<Link to="/contact" className={quietLink}>
					Contact
				</Link>
				<Link to="/terms" className={quietLink}>
					Terms
				</Link>
				<Link to="/privacy" className={quietLink}>
					Privacy
				</Link>
			</footer>
		</div>
	);
}

/** Where to go once signed in (`?next=/path`), and the address of another page that keeps it in mind. */
function useReturn() {
	const to = returnPath(useSearchParams()[0].get("next"), location.origin);
	return {
		to,
		via: (path: string) => (to === "/" ? path : `${path}?${new URLSearchParams({ next: to })}`),
	};
}

export function LogIn() {
	const { me, reload } = useMe();
	const { to, via } = useReturn();
	const [codeFor, setCodeFor] = useState<string | null>(null);
	const { run, busy, error } = useAction(async (input: object) => {
		const answer = await api<SignIn>("POST", "/auth/login", input);
		if (answer.codeFor) setCodeFor(answer.codeFor);
		else await reload();
	});
	if (me) return <Navigate to={to} replace />;
	if (codeFor) return <SecondStep token={codeFor} onRestart={() => setCodeFor(null)} />;
	return (
		<Narrow title="Sign in">
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				<TextField label="Email" name="email" type="email" autoComplete="email" required />
				<TextField
					label="Password"
					name="password"
					type="password"
					autoComplete="current-password"
					required
				/>
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Sign in
				</Button>
			</form>
			<p className="mt-4 text-sm text-muted-foreground">
				<Link to="/forgot" className="underline">
					Forgot your password?
				</Link>
			</p>
			<p className="mt-2 text-sm text-muted-foreground">
				New here?{" "}
				<Link to={to.startsWith("/join/") ? to : via("/signup")} className="underline">
					Create an account
				</Link>
			</p>
		</Narrow>
	);
}

/** Asks for the code, when the person has two-step sign-in. */
function SecondStep({ token, onRestart }: { token: string; onRestart: () => void }) {
	const { reload } = useMe();
	const [lost, setLost] = useState(false);
	const { run, busy, error } = useAction(async (input: object) => {
		await api("POST", "/auth/login/code", { ...input, token });
		await reload();
	});
	return (
		<Narrow title="Enter your code">
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				{lost ? (
					<TextField
						key="recovery"
						label="Recovery code"
						hint="One of the codes you saved when you turned this on."
						name="code"
						autoComplete="off"
						autoCapitalize="none"
						spellCheck={false}
						autoFocus
						required
					/>
				) : (
					<TextField
						key="app"
						label="Code"
						hint="The 6 digits in your authenticator app."
						name="code"
						inputMode="numeric"
						autoComplete="one-time-code"
						maxLength={7}
						autoFocus
						required
					/>
				)}
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Sign in
				</Button>
			</form>
			<div className="mt-4 flex flex-col items-start gap-2">
				<Button variant="link" className="h-auto p-0" onClick={() => setLost(!lost)}>
					{lost ? "Use my authenticator app" : "I don't have my phone"}
				</Button>
				<Button variant="link" className="h-auto p-0" onClick={onRestart}>
					Start again
				</Button>
			</div>
		</Narrow>
	);
}

export function SignUp({ invite, workspace }: { invite?: string; workspace?: string }) {
	const { me, reload } = useMe();
	const { to, via } = useReturn();
	const navigate = useNavigate();
	const { run, busy, error } = useAction(async (input: object) => {
		const { workspaceId } = await api<{ workspaceId: string }>("POST", "/auth/signup", {
			...input,
			invite,
		});
		await reload();
		if (invite) navigate(`/w/${workspaceId}`);
	});
	if (me && !invite) return <Navigate to={to} replace />;
	return (
		<Narrow title={workspace ? `Join ${workspace}` : "Create an account"}>
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				<TextField label="Your name" name="name" autoComplete="name" required />
				{!invite && <TextField label="Workspace name" name="workspace" required />}
				<TextField label="Email" name="email" type="email" autoComplete="email" required />
				<TextField
					label="Password"
					hint="10 characters or more"
					name="password"
					type="password"
					autoComplete="new-password"
					minLength={10}
					required
				/>
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Create account
				</Button>
			</form>
			<p className="mt-4 text-sm text-muted-foreground">
				Have an account?{" "}
				<Link
					to={invite ? `/login?${new URLSearchParams({ next: `/join/${invite}` })}` : via("/login")}
					className="underline"
				>
					Sign in
				</Link>
			</p>
		</Narrow>
	);
}

export function Join() {
	const { token = "" } = useParams();
	const { me, reload } = useMe();
	const navigate = useNavigate();
	const { data, error } = useApi<{ workspace: string }>(`/join/${token}`);
	const join = useAction(async () => {
		const { workspaceId } = await api<{ workspaceId: string }>("POST", `/join/${token}`);
		await reload();
		navigate(`/w/${workspaceId}`);
	});
	if (error) {
		return (
			<Narrow title={error.message}>
				<p className="text-muted-foreground">Ask the person who sent it for a new link.</p>
				<Button variant="outline" className="mt-6" asChild>
					<Link to="/">{me ? "Open the app" : "Go to the start page"}</Link>
				</Button>
			</Narrow>
		);
	}
	if (!data) {
		return (
			<div className="px-4">
				<Loading />
			</div>
		);
	}
	if (!me) return <SignUp invite={token} workspace={data.workspace} />;
	return (
		<Narrow title={`Join ${data.workspace}`}>
			<ErrorNote>{join.error}</ErrorNote>
			<Button onClick={() => join.run()} disabled={join.busy} className="max-w-full">
				<span className="truncate">Join as {me.user.name}</span>
			</Button>
			<p className="mt-4 text-sm text-muted-foreground">
				You're signed in as <span className="break-all">{me.user.email}</span>.{" "}
				<Button
					variant="link"
					className="h-auto p-0 text-muted-foreground underline"
					onClick={() => signOut(location.pathname)}
				>
					Use another account
				</Button>
			</p>
		</Narrow>
	);
}
