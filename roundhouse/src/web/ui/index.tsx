// The app's own parts, put together from shadcn's in components/ui. Pages take what they need from both. See docs/look.md.
import { cn } from "cn";
import {
	CircleAlertIcon,
	CircleCheckIcon,
	CircleDashedIcon,
	CircleXIcon,
	LoaderCircleIcon,
	MinusIcon,
	PlusIcon,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import {
	type ButtonProps as AriaButtonProps,
	TextField as AriaTextField,
	type TextFieldProps as AriaTextFieldProps,
	FieldError,
	Group,
	type Key,
	NumberField,
	Text,
} from "react-aria-components";
import { Link } from "react-router";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button as ShadButton } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxItem, ComboboxList } from "@/components/ui/combobox";
import { DialogFooter, DialogHeader, DialogTitle, Dialog as ShadDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyContent, EmptyDescription, Empty as ShadEmpty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	SelectItem,
	SelectList,
	SelectPopover,
	SelectTrigger,
	SelectValue,
	Select as ShadSelect,
} from "@/components/ui/select";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Switch as ShadSwitch } from "@/components/ui/switch";
import { Tabs as ShadTabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";

const looks = { main: "default", danger: "destructive", bare: "ghost" } as const;
type Look = keyof typeof looks;
export type ButtonProps = Omit<AriaButtonProps, "className"> & {
	look?: Look;
	small?: boolean;
	className?: string;
};

/** Fingers need more room than a mouse. */
const touch = "pointer-coarse:min-h-10";

export function Button({ look, small, className, ...props }: ButtonProps) {
	return (
		<ShadButton
			{...props}
			variant={look ? looks[look] : "outline"}
			size={small ? "sm" : "default"}
			className={cn(touch, className)}
		/>
	);
}

/** A button known by its icon. `label` is read out, and shown on hover. */
export function IconButton({
	label,
	children,
	look = "bare",
	small,
	className,
	...props
}: ButtonProps & { label: string }) {
	return (
		<TooltipTrigger delay={500}>
			<ShadButton
				{...props}
				variant={looks[look]}
				size={small ? "icon-sm" : "icon"}
				aria-label={label}
				className={cn(touch, "pointer-coarse:min-w-10", className)}
			>
				{children}
			</ShadButton>
			<Tooltip>{label}</Tooltip>
		</TooltipTrigger>
	);
}

const fieldLook = "group/field flex w-full flex-col gap-1.5";
const helpLook = "text-xs/relaxed text-muted-foreground [&_a]:underline [&_a]:underline-offset-3";

type FieldProps = Omit<AriaTextFieldProps, "className"> & {
	label: string;
	/** The label is only read out. */
	hideLabel?: boolean;
	help?: ReactNode;
	placeholder?: string;
	/** Many lines. */
	rows?: number;
	mono?: boolean;
	/** What is wrong with it, in words. Marks the field too. */
	wrong?: string;
	className?: string;
};
export function Field({
	label,
	hideLabel,
	help,
	placeholder,
	rows,
	mono,
	wrong,
	className,
	...props
}: FieldProps) {
	const look = cn(mono && "font-mono md:text-[13px]", touch);
	return (
		<AriaTextField isInvalid={!!wrong} {...props} data-slot="field" className={cn(fieldLook, className)}>
			<Label className={cn(hideLabel && "sr-only")}>{label}</Label>
			{rows ? (
				<Textarea
					className={look}
					rows={rows}
					placeholder={placeholder}
					style={{ minHeight: `${rows * 1.43 + 1.1}rem` }}
				/>
			) : (
				<Input className={look} placeholder={placeholder} />
			)}
			{help && (
				<Text slot="description" className={helpLook}>
					{help}
				</Text>
			)}
			<FieldError className="text-destructive text-xs/relaxed">{wrong}</FieldError>
		</AriaTextField>
	);
}

export type Option<K extends string = string> = { id: K; label: string; note?: string; disabled?: boolean };

/** One line of a list or a menu: what it is, and a note under it. */
const Entry = ({ label, note }: { label: string; note?: string }) => (
	<span className="grid min-w-0 whitespace-normal py-0.5">
		<Text slot="label">{label}</Text>
		{note && (
			<Text slot="description" className="text-muted-foreground! text-xs/snug">
				{note}
			</Text>
		)}
	</span>
);

export function Select<K extends string>(props: {
	label: string;
	hideLabel?: boolean;
	options: Option<K>[];
	value: K | null;
	onChange: (value: K) => void;
	placeholder?: string;
	small?: boolean;
	className?: string;
}) {
	return (
		<ShadSelect
			className={cn(fieldLook, props.className)}
			aria-label={props.hideLabel ? props.label : undefined}
			value={props.value}
			onChange={(key: Key | null) => key !== null && props.onChange(key as K)}
			placeholder={props.placeholder}
		>
			{!props.hideLabel && <Label elementType="span">{props.label}</Label>}
			<SelectTrigger className={touch} size={props.small ? "sm" : "default"}>
				<SelectValue className="min-w-0">
					{({ selectedText, defaultChildren, isPlaceholder }) => (
						<span className="truncate">{isPlaceholder ? defaultChildren : selectedText}</span>
					)}
				</SelectValue>
			</SelectTrigger>
			<SelectPopover className="max-w-[min(26rem,calc(100vw-1.5rem))] w-auto min-w-(--trigger-width)">
				<SelectList items={props.options} className="p-1">
					{(option) => (
						<SelectItem id={option.id} textValue={option.label} isDisabled={option.disabled}>
							<Entry label={option.label} note={option.note} />
						</SelectItem>
					)}
				</SelectList>
			</SelectPopover>
		</ShadSelect>
	);
}

/** A small whole number, with a button on each side. */
export function Stepper(props: {
	label: string;
	value: number;
	min: number;
	max: number;
	onChange: (value: number) => void;
	className?: string;
}) {
	const side = "rounded-none pointer-coarse:size-10";
	return (
		<NumberField
			className={cn("inline-flex items-center gap-2.5", props.className)}
			value={props.value}
			minValue={props.min}
			maxValue={props.max}
			onChange={(value) => !Number.isNaN(value) && value !== props.value && props.onChange(value)}
		>
			<Label>{props.label}</Label>
			<Group className="flex h-8 items-center overflow-hidden rounded-lg border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/40 pointer-coarse:h-10">
				<ShadButton slot="decrement" variant="ghost" size="icon-sm" className={side}>
					<MinusIcon aria-hidden />
				</ShadButton>
				<Input className="h-full w-8 rounded-none border-0 px-0 text-center font-medium focus-visible:ring-0" />
				<ShadButton slot="increment" variant="ghost" size="icon-sm" className={side}>
					<PlusIcon aria-hidden />
				</ShadButton>
			</Group>
		</NumberField>
	);
}

/** Text with suggestions under it. Anything can be typed. */
export function Suggest(props: {
	label: string;
	help?: ReactNode;
	placeholder?: string;
	value: string;
	onChange: (value: string) => void;
	options: string[];
	mono?: boolean;
	autoFocus?: boolean;
}) {
	const look = props.mono ? "font-mono md:text-[13px]" : "";
	return (
		<Combobox
			className={fieldLook}
			allowsCustomValue
			menuTrigger="input"
			autoFocus={props.autoFocus}
			inputValue={props.value}
			onInputChange={props.onChange}
			// What is there already is no suggestion, and its list would lie over the dialog's buttons.
			items={props.options.filter((id) => id !== props.value).map((id) => ({ id }))}
			// The server already picked what fits.
			defaultFilter={() => true}
		>
			<Label>{props.label}</Label>
			<Input className={cn(look, touch)} placeholder={props.placeholder} spellCheck={false} />
			{props.help && (
				<Text slot="description" className={helpLook}>
					{props.help}
				</Text>
			)}
			<ComboboxContent>
				<ComboboxList>
					{(option: { id: string }) => (
						<ComboboxItem className={cn("break-all", look)} id={option.id} textValue={option.id}>
							{option.id}
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

/** A button with a menu. The button is the first child. */
export function Menu({
	button,
	items,
}: {
	button: ReactNode;
	items: (Option & { danger?: boolean; onAction: () => void })[];
}) {
	return (
		<DropdownMenuTrigger>
			{button}
			<DropdownMenu className="w-auto min-w-40 max-w-[min(22rem,calc(100vw-1.5rem))]">
				{items.map((item) => (
					<DropdownMenuItem
						key={item.id}
						id={item.id}
						onAction={item.onAction}
						isDisabled={item.disabled}
						textValue={item.label}
						variant={item.danger ? "destructive" : "default"}
						className="pointer-coarse:min-h-10"
					>
						<Entry label={item.label} note={item.note} />
					</DropdownMenuItem>
				))}
			</DropdownMenu>
		</DropdownMenuTrigger>
	);
}

/** A few options side by side, always exactly one on. */
export function Choice<K extends string>(props: {
	label: string;
	options: Option<K>[];
	value: K;
	onChange: (value: K) => void;
	className?: string;
}) {
	return (
		<ToggleGroup
			className={cn("max-w-full rounded-lg bg-muted p-[3px]", props.className)}
			spacing={0.5}
			aria-label={props.label}
			disallowEmptySelection
			selectedKeys={[props.value]}
			onSelectionChange={(keys: Set<Key>) => props.onChange([...keys][0] as K)}
		>
			{props.options.map((option) => (
				<ToggleGroupItem
					key={option.id}
					id={option.id}
					isDisabled={option.disabled}
					className="h-6.5 min-w-0 rounded-md px-2.5 text-muted-foreground hover:bg-transparent hover:text-foreground data-selected:bg-background data-selected:text-foreground data-selected:shadow-xs dark:data-selected:bg-accent pointer-coarse:h-9"
				>
					{option.label}
				</ToggleGroupItem>
			))}
		</ToggleGroup>
	);
}

/** Views of the same thing, one at a time. Each `panel` is only there while it is open. */
export function Tabs<K extends string>(props: {
	label: string;
	tabs: { id: K; label: ReactNode; panel: ReactNode }[];
	value: K;
	onChange: (value: K) => void;
	className?: string;
	/** On the row of tabs, for a page whose edges aren't its panel's. */
	listClassName?: string;
}) {
	return (
		<ShadTabs
			className={cn("min-h-0 gap-0", props.className)}
			selectedKey={props.value}
			onSelectionChange={(key: Key) => props.onChange(key as K)}
		>
			<div className={cn("overflow-x-auto overflow-y-hidden border-b", props.listClassName)}>
				<TabsList aria-label={props.label} variant="line" className="h-9! gap-3 p-0">
					{props.tabs.map((tab) => (
						<TabsTrigger
							key={tab.id}
							id={tab.id}
							className="h-full cursor-pointer px-1 text-muted-foreground after:bottom-0! focus-visible:ring-inset"
						>
							{tab.label}
						</TabsTrigger>
					))}
				</TabsList>
			</div>
			{props.tabs.map((tab) => (
				<TabsContent key={tab.id} id={tab.id} className="min-h-0">
					{tab.panel}
				</TabsContent>
			))}
		</ShadTabs>
	);
}

export function Switch(props: {
	children: ReactNode;
	on: boolean;
	onChange: (on: boolean) => void;
	disabled?: boolean;
	className?: string;
}) {
	const id = useId();
	return (
		<span className={cn("inline-flex items-center gap-2 pointer-coarse:min-h-10", props.className)}>
			<ShadSwitch id={id} isSelected={props.on} onChange={props.onChange} isDisabled={props.disabled} />
			<Label htmlFor={id} className="font-normal leading-snug">
				{props.children}
			</Label>
		</span>
	);
}

/** Open while `open`. Escape and a click outside call onClose. */
export function Dialog(props: {
	open: boolean;
	onClose: () => void;
	title: string;
	children: ReactNode;
	/** Buttons, the main one last. */
	actions?: ReactNode;
	wide?: boolean;
}) {
	return (
		<ShadDialog
			isOpen={props.open}
			onOpenChange={(open) => !open && props.onClose()}
			showCloseButton={!props.actions}
			className={cn(
				"max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] gap-5 overflow-y-auto p-5",
				props.wide ? "sm:max-w-3xl" : "sm:max-w-lg",
			)}
		>
			<DialogHeader>
				<DialogTitle level={2}>{props.title}</DialogTitle>
			</DialogHeader>
			{props.children}
			{props.actions && (
				<DialogFooter className="-mx-5 -mb-5 flex-row flex-wrap justify-end px-5 py-3.5">
					{props.actions}
				</DialogFooter>
			)}
		</ShadDialog>
	);
}

export type State = "go" | "look" | "halt" | "work" | "idle";
const lamps = {
	go: [CircleCheckIcon, "text-done"],
	work: [LoaderCircleIcon, "text-running animate-[spin_1.6s_linear_infinite]"],
	look: [CircleAlertIcon, "text-attention"],
	halt: [CircleXIcon, "text-failed"],
	idle: [CircleDashedIcon, "text-muted-foreground"],
} as const;
/** A state: a shape, a color and a word. */
export function Lamp({
	state,
	children,
	className,
}: {
	state: State;
	children: ReactNode;
	className?: string;
}) {
	const [Icon, look] = lamps[state];
	return (
		<span
			data-slot="lamp"
			data-state={state}
			className={cn("inline-flex min-w-0 items-start gap-1.5", className)}
		>
			{/* As high as the first line of the words, however many there are. */}
			<span className="flex h-[1lh] shrink-0 items-center">
				<Icon aria-hidden className={cn("size-3.5", look)} />
			</span>
			<span className="min-w-0">{children}</span>
		</span>
	);
}

/** `used` and `ahead` (where it is heading by the reset) go from 0 to 1. */
export function Meter(props: { label: string; words: string; used: number; ahead?: number; state?: State }) {
	const used = Math.min(1, Math.max(0, props.used));
	const ahead = Math.min(1, Math.max(used, props.ahead ?? used));
	const color =
		props.state === "halt" ? "bg-failed" : props.state === "look" ? "bg-attention" : "bg-foreground";
	return (
		<div
			data-slot="meter"
			className="grid grid-cols-[minmax(0,1fr)] gap-1.5"
			role="meter"
			aria-label={props.label}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={Math.round(used * 100)}
			aria-valuetext={props.words}
		>
			<div className="flex justify-between gap-3">
				<span className="truncate">{props.label}</span>
				<span className="shrink-0">{props.words}</span>
			</div>
			<div className="relative h-1.5 overflow-hidden rounded-full bg-foreground/10">
				<div
					className={cn("absolute inset-y-0 left-0 rounded-full", color)}
					style={{ width: `${used * 100}%` }}
				/>
				{ahead > used && (
					<div
						className={cn("absolute inset-y-0 left-0 rounded-full opacity-30", color)}
						style={{ width: `${ahead * 100}%` }}
					/>
				)}
			</div>
		</div>
	);
}

/** The line at the top of every page: the way to the other pages, what this is, and what can be done with all of it. */
export function Bar({
	trail,
	title,
	tools,
	children,
}: {
	/** The way back, in front of the name. The name may be long then, so it breaks instead of the bar. */
	trail?: ReactNode;
	title: ReactNode;
	tools?: ReactNode;
	children?: ReactNode;
}) {
	return (
		<header
			data-slot="bar"
			className={cn(
				"flex min-h-13 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-3 py-2 md:px-4",
				trail &&
					// On a phone the name has a line of its own, under the way back and the buttons.
					"max-md:[&>h1]:order-1 max-md:[&>h1]:basis-full max-md:[&>[data-slot=lamp]]:order-1 md:flex-nowrap md:[&>div]:shrink-0",
			)}
		>
			<SidebarTrigger aria-label="Menu" className="pointer-coarse:size-10 -ml-1 text-muted-foreground" />
			{trail}
			<h1 className="min-w-0 font-semibold text-[0.9375rem]">{title}</h1>
			{children}
			{tools && (
				<div className="ml-auto flex flex-wrap items-center gap-2 max-md:has-[>.max-md\:w-full]:w-full">
					{tools}
				</div>
			)}
		</header>
	);
}

export function Page({
	title,
	tools,
	children,
	wide,
}: {
	title: string;
	tools?: ReactNode;
	children: ReactNode;
	/** Tables and charts take the room there is. */
	wide?: boolean;
}) {
	return (
		<main className="flex h-full flex-col">
			<title>{`${title} · Roundhouse`}</title>
			<Bar title={title} tools={tools} />
			{/* relative holds hidden text, which would otherwise make the whole window scroll. */}
			<div className="relative min-h-0 flex-1 overflow-y-auto">
				<div
					className={cn(
						"mx-auto grid grid-cols-[minmax(0,1fr)] gap-9 px-4 pt-6 pb-16 md:px-8",
						wide ? "max-w-7xl" : "max-w-5xl",
					)}
				>
					{children}
				</div>
			</div>
		</main>
	);
}
export function Section({
	title,
	tools,
	note,
	children,
	className,
}: {
	title: string;
	tools?: ReactNode;
	note?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	return (
		<section className={cn("grid grid-cols-[minmax(0,1fr)] content-start gap-3", className)}>
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
				<div>
					<h2 className="font-semibold">{title}</h2>
					{note && <p className="text-muted-foreground">{note}</p>}
				</div>
				{tools}
			</div>
			{children}
		</section>
	);
}
/** While something is read. Says so only when it takes long enough to wonder; nothing flashes past. */
export function Loading({ children = "Reading…" }: { children?: string }) {
	return (
		<p className="fade-in-0 animate-in fill-mode-backwards text-muted-foreground delay-500" aria-busy="true">
			{children}
		</p>
	);
}
/** Nothing here yet: what goes here, and the one button that puts it there. */
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
	return (
		<ShadEmpty className="border py-10">
			<EmptyDescription className="max-w-prose text-pretty">{children}</EmptyDescription>
			{action && <EmptyContent>{action}</EmptyContent>}
		</ShadEmpty>
	);
}
/** The hub's own words, with the pages they send people to as links. */
export const Linked = ({ children }: { children: string }) =>
	children.split(/\b((?:Models|Usage) page)\b/).map((part, i) =>
		i % 2 ? (
			<Link
				key={part + i}
				to={`/${part.split(" ")[0]!.toLowerCase()}`}
				className="underline underline-offset-3"
			>
				{part}
			</Link>
		) : (
			part
		),
	);

export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
	return (
		<Alert className="border-destructive/40 py-2.5">
			<CircleXIcon className="text-destructive!" aria-hidden />
			<AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-foreground">
				<span className="min-w-0 wrap-anywhere">
					<Linked>{error instanceof Error ? error.message : String(error)}</Linked>
				</span>
				{retry && (
					<Button small onPress={retry}>
						Try again
					</Button>
				)}
			</AlertDescription>
		</Alert>
	);
}

/** Says something happened, at the corner of the screen. With an action (such as Undo) it stays longer. */
export const say = (text: string, action?: { label: string; run: () => void }) =>
	toast(text, {
		duration: action ? 9000 : 5000,
		action: action && { label: action.label, onClick: action.run },
	});
