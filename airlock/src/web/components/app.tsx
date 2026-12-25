import { type ComponentProps, type ReactNode, useId } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useTitle } from "@/lib/page";
import { Heading } from "./Heading";

/** A page inside the shell: its title, buttons on the right, and the content. */
export function Page({
	title,
	tabTitle = title,
	actions,
	children,
}: {
	title: string;
	/** The browser tab's name, when it should say more than the title. */
	tabTitle?: string;
	actions?: ReactNode;
	children: ReactNode;
}) {
	useTitle(tabTitle);
	return (
		<>
			<header className="print:hidden flex min-h-14 items-center gap-2 border-b px-4">
				<SidebarTrigger />
				<Heading className="flex-1 truncate font-semibold">{title}</Heading>
				{actions}
			</header>
			<div className="mx-auto w-full max-w-5xl space-y-6 p-4 md:p-6">{children}</div>
		</>
	);
}

/** A labeled text input. The label is what tests and screen readers find it by. */
export function TextField({
	label,
	hint,
	...props
}: ComponentProps<"input"> & { label: string; name: string; hint?: string }) {
	const id = useId();
	return (
		<Field>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Input aria-describedby={hint && `${id}-hint`} {...props} id={id} />
			{hint && <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>}
		</Field>
	);
}

export function ErrorNote({ children }: { children?: ReactNode }) {
	return children ? (
		<Alert variant="destructive">
			<AlertDescription>{children}</AlertDescription>
		</Alert>
	) : null;
}

/** Stands in for a list or page while it loads. Unseen at first, so a quick answer doesn't flash. */
export function Loading() {
	return (
		<div
			role="status"
			aria-label="Loading"
			className="animate-in space-y-3 py-4 delay-200 duration-300 fill-mode-backwards fade-in"
		>
			<Skeleton className="h-6 w-1/3" />
			<Skeleton className="h-20 w-full" />
			<Skeleton className="h-20 w-full" />
		</div>
	);
}
