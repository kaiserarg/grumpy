// The parts every page is made of. Behavior is React Aria's; the look is ui.css. See docs/look.md.
import { CaretDown, Minus, Plus, X } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import {
	Button as AriaButton,
	type ButtonProps as AriaButtonProps,
	Dialog as AriaDialog,
	Menu as AriaMenu,
	Select as AriaSelect,
	Switch as AriaSwitch,
	Tabs as AriaTabs,
	TextField as AriaTextField,
	type TextFieldProps as AriaTextFieldProps,
	UNSTABLE_Toast as AriaToast,
	UNSTABLE_ToastContent as AriaToastContent,
	ComboBox,
	FieldError,
	Group,
	Heading,
	Input,
	type Key,
	Label,
	ListBox,
	ListBoxItem,
	MenuItem,
	MenuTrigger,
	Modal,
	ModalOverlay,
	NumberField,
	Popover,
	SelectValue,
	Tab,
	TabList,
	TabPanel,
	Text,
	TextArea,
	UNSTABLE_ToastQueue as ToastQueue,
	UNSTABLE_ToastRegion as ToastRegion,
	ToggleButton,
	ToggleButtonGroup,
	Tooltip,
	TooltipTrigger,
} from "react-aria-components";
import { Link } from "react-router";
import "./ui.css";

type Look = "main" | "danger" | "bare";
export type ButtonProps = Omit<AriaButtonProps, "className"> & {
	look?: Look;
	small?: boolean;
	className?: string;
};

export function Button({ look, small, className = "", ...props }: ButtonProps) {
	return <AriaButton {...props} className={`button ${look ?? ""} ${small ? "small" : ""} ${className}`} />;
}

/** A button known by its icon. `label` is read out, and shown on hover. */
export function IconButton({ label, children, look = "bare", ...props }: ButtonProps & { label: string }) {
	return (
		<TooltipTrigger delay={500}>
			<Button {...props} look={look} aria-label={label} className={`icon ${props.className ?? ""}`}>
				{children}
			</Button>
			<Tooltip className="tip" offset={6}>
				{label}
			</Tooltip>
		</TooltipTrigger>
	);
}

type FieldProps = Omit<AriaTextFieldProps, "className"> & {
	label: string;
	help?: ReactNode;
	placeholder?: string;
	/** Many lines. */
	rows?: number;
	mono?: boolean;
	/** What is wrong with it, in words. Marks the field too. */
	wrong?: string;
};
export function Field({ label, help, placeholder, rows, mono, wrong, ...props }: FieldProps) {
	const className = `input ${mono ? "mono" : ""}`;
	return (
		<AriaTextField isInvalid={!!wrong} {...props} className="field">
			<Label>{label}</Label>
			{rows ? (
				<TextArea className={className} rows={rows} placeholder={placeholder} />
			) : (
				<Input className={className} placeholder={placeholder} />
			)}
			{help && (
				<Text slot="description" className="help">
					{help}
				</Text>
			)}
			<FieldError className="wrong">{wrong}</FieldError>
		</AriaTextField>
	);
}

export type Option<K extends string = string> = { id: K; label: string; note?: string; disabled?: boolean };

export function Select<K extends string>(props: {
	label: string;
	hideLabel?: boolean;
	options: Option<K>[];
	value: K | null;
	onChange: (value: K) => void;
	placeholder?: string;
}) {
	return (
		<AriaSelect
			className="field select"
			aria-label={props.hideLabel ? props.label : undefined}
			value={props.value}
			onChange={(key) => key !== null && props.onChange(key as K)}
			placeholder={props.placeholder}
		>
			{!props.hideLabel && <Label className="label">{props.label}</Label>}
			<AriaButton className="button">
				<SelectValue>
					{({ selectedText, defaultChildren, isPlaceholder }) =>
						isPlaceholder ? defaultChildren : selectedText
					}
				</SelectValue>
				<CaretDown size={14} aria-hidden />
			</AriaButton>
			<Popover className="popover">
				<ListBox className="list" items={props.options}>
					{(option) => (
						<ListBoxItem
							className="item"
							id={option.id}
							textValue={option.label}
							isDisabled={option.disabled}
						>
							<Text slot="label">{option.label}</Text>
							{option.note && (
								<Text slot="description" elementType="small">
									{option.note}
								</Text>
							)}
						</ListBoxItem>
					)}
				</ListBox>
			</Popover>
		</AriaSelect>
	);
}

/** A small whole number, with a button on each side. */
export function Stepper(props: {
	label: string;
	value: number;
	min: number;
	max: number;
	onChange: (value: number) => void;
}) {
	return (
		<NumberField
			className="stepper"
			value={props.value}
			minValue={props.min}
			maxValue={props.max}
			onChange={(value) => !Number.isNaN(value) && value !== props.value && props.onChange(value)}
		>
			<Label>{props.label}</Label>
			<Group className="box">
				<AriaButton slot="decrement" className="button icon">
					<Minus size={14} aria-hidden />
				</AriaButton>
				<Input className="number" />
				<AriaButton slot="increment" className="button icon">
					<Plus size={14} aria-hidden />
				</AriaButton>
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
	return (
		<ComboBox
			className="field"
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
			<Input
				className={`input ${props.mono ? "mono" : ""}`}
				placeholder={props.placeholder}
				spellCheck={false}
			/>
			{props.help && (
				<Text slot="description" className="help">
					{props.help}
				</Text>
			)}
			<Popover className="popover">
				<ListBox className="list">
					{(option: { id: string }) => (
						<ListBoxItem className={`item ${props.mono ? "mono" : ""}`} id={option.id} textValue={option.id}>
							{option.id}
						</ListBoxItem>
					)}
				</ListBox>
			</Popover>
		</ComboBox>
	);
}

/** A button with a menu. The button is the first child. */
export function Menu({ button, items }: { button: ReactNode; items: (Option & { onAction: () => void })[] }) {
	return (
		<MenuTrigger>
			{button}
			<Popover className="popover">
				<AriaMenu className="list" items={items}>
					{(item) => (
						<MenuItem
							className="item"
							id={item.id}
							onAction={item.onAction}
							isDisabled={item.disabled}
							textValue={item.label}
						>
							<Text slot="label">{item.label}</Text>
							{item.note && (
								<Text slot="description" elementType="small">
									{item.note}
								</Text>
							)}
						</MenuItem>
					)}
				</AriaMenu>
			</Popover>
		</MenuTrigger>
	);
}

/** A few options side by side, always exactly one on. */
export function Choice<K extends string>(props: {
	label: string;
	options: Option<K>[];
	value: K;
	onChange: (value: K) => void;
}) {
	return (
		<ToggleButtonGroup
			className="choice"
			aria-label={props.label}
			disallowEmptySelection
			selectedKeys={[props.value]}
			onSelectionChange={(keys: Set<Key>) => props.onChange([...keys][0] as K)}
		>
			{props.options.map((option) => (
				<ToggleButton key={option.id} id={option.id} className="button" isDisabled={option.disabled}>
					{option.label}
				</ToggleButton>
			))}
		</ToggleButtonGroup>
	);
}

/** Views of the same thing, one at a time. Each `panel` is only there while it is open. */
export function Tabs<K extends string>(props: {
	label: string;
	tabs: { id: K; label: ReactNode; panel: ReactNode }[];
	value: K;
	onChange: (value: K) => void;
}) {
	return (
		<AriaTabs
			className="tabs"
			selectedKey={props.value}
			onSelectionChange={(key: Key) => props.onChange(key as K)}
		>
			<TabList aria-label={props.label} className="tab-list">
				{props.tabs.map((tab) => (
					<Tab key={tab.id} id={tab.id} className="tab">
						{tab.label}
					</Tab>
				))}
			</TabList>
			{props.tabs.map((tab) => (
				<TabPanel key={tab.id} id={tab.id} className="tab-panel">
					{tab.panel}
				</TabPanel>
			))}
		</AriaTabs>
	);
}

export function Switch(props: {
	children: ReactNode;
	on: boolean;
	onChange: (on: boolean) => void;
	disabled?: boolean;
}) {
	return (
		<AriaSwitch
			className="switch"
			isSelected={props.on}
			onChange={props.onChange}
			isDisabled={props.disabled}
		>
			<span className="track" />
			{props.children}
		</AriaSwitch>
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
		<ModalOverlay
			className="veil"
			isOpen={props.open}
			onOpenChange={(open) => !open && props.onClose()}
			isDismissable
		>
			<Modal className={`modal ${props.wide ? "wide" : ""}`}>
				<AriaDialog className="dialog">
					<Heading slot="title" level={2}>
						{props.title}
					</Heading>
					{props.children}
					{props.actions && <div className="actions">{props.actions}</div>}
				</AriaDialog>
			</Modal>
		</ModalOverlay>
	);
}

export type State = "go" | "look" | "halt" | "work" | "idle";
const shapes: Record<State, ReactNode> = {
	go: <circle cx="5.5" cy="5.5" r="5.5" />,
	work: <circle cx="5.5" cy="5.5" r="5.5" />,
	look: <path d="M5.5 0.5 11 10.5H0Z" />,
	halt: <rect x="0.5" y="0.5" width="10" height="10" />,
	idle: <circle cx="5.5" cy="5.5" r="4.5" />,
};
/** A state: a shape, a color and a word. */
export function Lamp({ state, children }: { state: State; children: ReactNode }) {
	return (
		<span className={`lamp ${state}`}>
			<svg viewBox="0 0 11 11" aria-hidden="true">
				{shapes[state]}
			</svg>
			<span>{children}</span>
		</span>
	);
}

/** `used` and `ahead` (where it is heading by the reset) go from 0 to 1. */
export function Meter(props: { label: string; words: string; used: number; ahead?: number; state?: State }) {
	const used = Math.min(1, Math.max(0, props.used));
	const ahead = Math.min(1, Math.max(used, props.ahead ?? used));
	return (
		<div
			className={`meter ${props.state ?? ""}`}
			role="meter"
			aria-label={props.label}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={Math.round(used * 100)}
			aria-valuetext={props.words}
		>
			<div className="words">
				<span>{props.label}</span>
				<span className="dense">{props.words}</span>
			</div>
			<div className="bar">
				<div className="used" style={{ width: `${used * 100}%` }} />
				{ahead > used && (
					<div className="ahead" style={{ left: `${used * 100}%`, width: `${(ahead - used) * 100}%` }} />
				)}
			</div>
		</div>
	);
}

export function Page({ title, tools, children }: { title: string; tools?: ReactNode; children: ReactNode }) {
	return (
		<main className="page">
			<title>{`${title} · Roundhouse`}</title>
			<header>
				<h1>{title}</h1>
				{tools && <div className="tools">{tools}</div>}
			</header>
			{children}
		</main>
	);
}
export function Section({
	title,
	tools,
	children,
}: {
	title: string;
	tools?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="section">
			<div className="head">
				<h2>{title}</h2>
				{tools}
			</div>
			{children}
		</section>
	);
}
/** While something is read. Says so only when it takes long enough to wonder; nothing flashes past. */
export function Loading({ children = "Reading…" }: { children?: string }) {
	return (
		<p className="loading" aria-busy="true">
			{children}
		</p>
	);
}
/** Nothing here yet: what goes here, and the one button that puts it there. */
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
	return (
		<div className="empty">
			<p>{children}</p>
			{action}
		</div>
	);
}
/** The hub's own words, with the pages they send people to as links. */
export const Linked = ({ children }: { children: string }) =>
	children.split(/\b((?:Models|Usage) page)\b/).map((part, i) =>
		i % 2 ? (
			<Link key={part + i} to={`/${part.split(" ")[0]!.toLowerCase()}`}>
				{part}
			</Link>
		) : (
			part
		),
	);

export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
	return (
		<div className="problem" role="alert">
			<span>
				<Linked>{error instanceof Error ? error.message : String(error)}</Linked>
			</span>
			{retry && (
				<Button small onPress={retry}>
					Try again
				</Button>
			)}
		</div>
	);
}

const queue = new ToastQueue<{ text: string; action?: { label: string; run: () => void } }>({
	maxVisibleToasts: 3,
});
/** Says something happened, at the corner of the screen. With an action (such as Undo) it stays longer. */
export const say = (text: string, action?: { label: string; run: () => void }) =>
	queue.add({ text, action }, { timeout: action ? 9000 : 5000 });
export function Toasts() {
	return (
		<ToastRegion queue={queue} className="toasts">
			{({ toast }) => (
				<AriaToast toast={toast} className="toast">
					<AriaToastContent>
						<Text slot="title">{toast.content.text}</Text>
					</AriaToastContent>
					{toast.content.action && (
						<Button
							small
							onPress={() => {
								toast.content.action?.run();
								queue.close(toast.key);
							}}
						>
							{toast.content.action.label}
						</Button>
					)}
					<AriaButton slot="close" className="button small icon" aria-label="Close">
						<X size={14} />
					</AriaButton>
				</AriaToast>
			)}
		</ToastRegion>
	);
}
