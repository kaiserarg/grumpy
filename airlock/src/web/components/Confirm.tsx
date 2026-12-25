import { type ReactNode, useState } from "react";
import { ErrorNote } from "@/components/app";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { fields, useAction } from "@/lib/hooks";

/**
 * Asks before something that can't be undone. `onConfirm` gets the fields in `children`, if there are any.
 * The question stays open with the error if it throws, and closes when it is done.
 */
export function Confirm({
	title,
	description,
	action,
	destructive = true,
	onConfirm,
	onClose,
	returnTo,
	children,
}: {
	title: string;
	description: ReactNode;
	/** What the button says: the thing that will happen, not "OK". */
	action: string;
	destructive?: boolean;
	onConfirm: (input: Record<string, string>) => Promise<unknown>;
	onClose: () => void;
	/** The id of what to focus afterwards, when it was opened from a menu, whose items are gone by then. */
	returnTo?: string;
	children?: ReactNode;
}) {
	// Screen readers and the keyboard carry on from the button that asked.
	const [opener] = useState(() => document.activeElement);
	const { run, busy, error } = useAction(async (input: Record<string, string>) => {
		await onConfirm(input);
		onClose();
	});
	return (
		<AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
			<AlertDialogContent
				onCloseAutoFocus={(event) => {
					const element = returnTo ? document.getElementById(returnTo) : opener;
					if (!(element instanceof HTMLElement)) return;
					event.preventDefault();
					element.focus();
				}}
			>
				<form onSubmit={(e) => run(fields(e))} className="grid min-w-0 gap-4">
					<AlertDialogHeader>
						<AlertDialogTitle className="max-w-full wrap-break-word">{title}</AlertDialogTitle>
						<AlertDialogDescription className="max-w-full wrap-break-word">
							{description}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{children}
					<ErrorNote>{error}</ErrorNote>
					<AlertDialogFooter>
						<AlertDialogCancel type="button" disabled={busy}>
							Cancel
						</AlertDialogCancel>
						<Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy}>
							{action}
						</Button>
					</AlertDialogFooter>
				</form>
			</AlertDialogContent>
		</AlertDialog>
	);
}
