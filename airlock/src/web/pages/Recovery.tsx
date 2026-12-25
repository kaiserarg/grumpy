import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { ErrorNote, Loading, TextField } from "@/components/app";
import { SignInFirst } from "@/components/SignInFirst";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { fields, useAction } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { Narrow } from "./SignIn";

const BackToSignIn = () => (
	<p className="mt-4 text-sm text-muted-foreground">
		<Link to="/login" className="underline">
			Back to sign in
		</Link>
	</p>
);

export function Forgot() {
	const [asked, setAsked] = useState<{ email: string; canSend: boolean }>();
	const { run, busy, error } = useAction(async (input: Record<string, string>) => {
		const { canSend } = await api<{ canSend: boolean }>("POST", "/auth/forgot", input);
		setAsked({ email: input.email ?? "", canSend });
	});
	if (asked) {
		return (
			<Narrow title={asked.canSend ? "Check your email" : "Ask for your link"}>
				<div role="status" className="space-y-3 text-sm">
					<p>
						If <strong className="break-all">{asked.email}</strong> has an account,{" "}
						{asked.canSend
							? "we've sent it a link to choose a new password. It works for an hour."
							: "a link to choose a new password is ready. It works for an hour."}
					</p>
					<p className="text-muted-foreground">
						{asked.canSend
							? "Nothing there? Look in your spam folder, or "
							: "This app can't send email yet, so "}
						<Link to="/contact" className="underline">
							ask us for help
						</Link>
						.
					</p>
				</div>
				<BackToSignIn />
			</Narrow>
		);
	}
	return (
		<Narrow title="Forgot your password?">
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				<TextField
					label="Email"
					hint="We'll make a link to choose a new one."
					name="email"
					type="email"
					autoComplete="email"
					required
				/>
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Get a link
				</Button>
			</form>
			<BackToSignIn />
		</Narrow>
	);
}

export function Reset() {
	const { token } = useParams();
	const { reload } = useMe();
	const navigate = useNavigate();
	const [link, setLink] = useState<{ email?: string; error?: string }>({});
	useEffect(() => {
		api<{ email: string }>("POST", "/auth/reset/check", { token }).then(setLink, (error: Error) =>
			setLink({ error: error.message }),
		);
	}, [token]);
	const { run, busy, error } = useAction(async (input: object) => {
		await api("POST", "/auth/reset", { ...input, token });
		// Every session has ended, also one in this browser.
		await reload();
		navigate("/login");
		toast.success("Password changed. Sign in with the new one.");
	});
	if (link.error) {
		return (
			<Narrow title="This link doesn't work">
				<div className="space-y-4">
					<ErrorNote>{link.error}</ErrorNote>
					<Button asChild className="w-full">
						<Link to="/forgot">Get a new link</Link>
					</Button>
				</div>
				<BackToSignIn />
			</Narrow>
		);
	}
	if (!link.email) return <Loading />;
	return (
		<Narrow title="Choose a new password">
			<form onSubmit={(e) => run(fields(e))} className="space-y-4">
				{/* It can't be changed. Password managers use it to know which account this is. */}
				<TextField
					label="Email"
					name="email"
					type="email"
					autoComplete="username"
					value={link.email}
					readOnly
				/>
				<TextField
					label="New password"
					hint="10 characters or more. This signs you out everywhere."
					name="password"
					type="password"
					autoComplete="new-password"
					minLength={10}
					required
				/>
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Change password
				</Button>
			</form>
			<BackToSignIn />
		</Narrow>
	);
}

export function Confirm() {
	const { token } = useParams();
	const { me, reload } = useMe();
	const navigate = useNavigate();
	const { run, busy, error } = useAction(async () => {
		await api("POST", "/auth/confirm", { token });
		await reload();
		navigate("/");
		toast.success("Email address confirmed");
	});
	const again = useAction(async () => {
		const { canSend } = await api<{ canSend: boolean }>("POST", "/auth/confirm/send");
		if (!canSend)
			throw new Error("This app can't send email yet. You can use it without confirming.");
		toast.success("Sent. Look in your inbox.");
	});
	if (!me) return <SignInFirst />;
	return (
		<Narrow title="Confirm your email">
			<div className="space-y-4">
				<p className="text-sm">
					Is <strong className="break-all">{me.user.email}</strong> your address?
				</p>
				<ErrorNote>{error}</ErrorNote>
				<Button onClick={() => run()} disabled={busy} className="w-full">
					Confirm
				</Button>
				{error && (
					<Button
						variant="outline"
						onClick={() => again.run()}
						disabled={again.busy}
						className="w-full"
					>
						Send me a new link
					</Button>
				)}
				<ErrorNote>{again.error}</ErrorNote>
			</div>
			<p className="mt-4 text-sm text-muted-foreground">
				<Link to="/" className="underline">
					Not now
				</Link>
			</p>
		</Narrow>
	);
}
