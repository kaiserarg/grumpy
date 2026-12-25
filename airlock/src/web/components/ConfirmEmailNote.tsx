import { X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { useMe } from "@/lib/me";

const DISMISSED = "confirm-email-dismissed";

/** Asks to confirm the email address, above every page, until it is done or dismissed for this visit. */
export function ConfirmEmailNote() {
	const { me } = useMe();
	const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(DISMISSED));
	const again = useAction(async () => {
		await api("POST", "/auth/confirm/send");
		toast.success("Sent. Look in your inbox.");
	});
	if (!me?.confirmEmail || dismissed === me.user.email) return null;
	const dismiss = () => {
		sessionStorage.setItem(DISMISSED, me.user.email);
		setDismissed(me.user.email);
	};
	return (
		<section
			aria-label="Confirm your email"
			className="flex items-center gap-2 border-b bg-muted py-2 pr-2 pl-4 text-sm"
		>
			<div className="min-w-0 flex-1">
				<p>
					Confirm your email: open the link we sent to{" "}
					<span className="break-all font-medium">{me.user.email}</span>.
				</p>
				{again.error && (
					<p role="alert" className="text-destructive">
						{again.error}
					</p>
				)}
			</div>
			<Button variant="outline" size="sm" onClick={() => again.run()} disabled={again.busy}>
				Send again
			</Button>
			<Button variant="ghost" size="icon-sm" onClick={dismiss} aria-label="Dismiss">
				<X />
			</Button>
		</section>
	);
}
