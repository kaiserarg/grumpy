import { cn } from "cn";
import { type ReactNode, useId } from "react";
import { Label } from "@/components/ui/label";
import { Switch as ShadSwitch } from "@/components/ui/switch";

/** Settings under each other, with a thin line between two. */
export const Rows = ({ children, className }: { children: ReactNode; className?: string }) => (
	<div className={cn("divide-y [&>:first-child]:pt-0", className)}>{children}</div>
);

/** One setting: what it is at the left, its control at the right, and under both what needs the whole width. */
export function Row(props: {
	name: string;
	/** Inside a `Section`, whose title is the heading above it. */
	inner?: boolean;
	about?: ReactNode;
	control?: ReactNode;
	children?: ReactNode;
}) {
	const Name = props.inner ? "h3" : "h2";
	return (
		<div className="grid grid-cols-[minmax(0,1fr)] gap-4 py-5">
			<div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
				<div className="grid min-w-0 flex-[1_1_16rem] gap-1">
					<Name className={props.inner ? "" : "font-medium"}>{props.name}</Name>
					{props.about && <p className="max-w-prose text-pretty text-muted-foreground">{props.about}</p>}
				</div>
				{props.control && <div className="min-w-0 max-w-full">{props.control}</div>}
			</div>
			{props.children}
		</div>
	);
}

/** A setting that is on or off. Its name is the switch's label. */
export function SwitchRow(props: {
	name: string;
	about?: ReactNode;
	on: boolean;
	disabled?: boolean;
	onChange: (on: boolean) => void;
	children?: ReactNode;
}) {
	const id = useId();
	return (
		<div className="grid gap-3 py-4">
			<div className="flex items-start justify-between gap-8">
				<div className="grid min-w-0 gap-1">
					<Label htmlFor={id} className="font-normal leading-normal">
						{props.name}
					</Label>
					{props.about && (
						<p id={`${id}-about`} className="max-w-prose text-pretty text-muted-foreground">
							{props.about}
						</p>
					)}
				</div>
				<ShadSwitch
					id={id}
					className="mt-px"
					aria-describedby={props.about ? `${id}-about` : undefined}
					isSelected={props.on}
					isDisabled={props.disabled}
					onChange={props.onChange}
				/>
			</div>
			{props.children}
		</div>
	);
}
