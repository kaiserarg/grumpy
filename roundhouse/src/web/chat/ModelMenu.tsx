import { CheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Dialog, Text } from "react-aria-components";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import type { Model } from "../../shared/model.ts";
import { short } from "../lib/words.ts";
import type { Usable } from "./data.ts";

export type First = { id: string; label: string; note: string };

const dollars = (n: number) => `$${n < 1 ? n.toFixed(2) : Number(n.toFixed(2))}`;
const about = (model: Model) => {
	const { input, output } = model.price;
	const price = model.local
		? "Free"
		: input === null || output === null
			? "Price unknown"
			: input + output === 0
				? "Free"
				: `${dollars(input)} in, ${dollars(output)} out`;
	return `${price}. ${short(model.context)} context`;
};

/** A searchable list of models, by provider, with a few choices of its own first. `button` opens it. */
export function ModelMenu(props: {
	button: ReactNode;
	label: string;
	usable: Usable;
	first: First[];
	value?: string;
	onChoose: (id: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const groups = [...props.usable.providers.values()]
		.map((provider) => ({
			id: `provider:${provider.id}`,
			name: provider.local ? `${provider.name}, on this machine` : provider.name,
			models: props.usable.list.filter((model) => model.provider === provider.id),
		}))
		.filter((group) => group.models.length);
	return (
		<PopoverTrigger isOpen={open} onOpenChange={setOpen}>
			{props.button}
			<Popover placement="top start" className="w-88 max-w-[calc(100vw-1.5rem)] gap-0 p-0">
				<Dialog aria-label={props.label} className="outline-none">
					{/* An empty search field would keep Escape for itself. */}
					<div
						onKeyDownCapture={(event) => {
							if (event.key !== "Escape") return;
							event.stopPropagation();
							setOpen(false);
						}}
					>
						<Command>
							<CommandInput placeholder="Search models" />
							<CommandList
								aria-label={props.label}
								className="max-h-[min(24rem,50dvh)]"
								selectionMode={props.value === undefined ? "none" : "single"}
								selectedKeys={props.value === undefined ? [] : [props.value]}
								onAction={(key) => {
									setOpen(false);
									props.onChoose(String(key));
								}}
								renderEmptyState={() => <CommandEmpty>No model by that name.</CommandEmpty>}
							>
								<CommandGroup id="first" aria-label="Automatic">
									{props.first.map((one) => (
										<Line key={one.id} id={one.id} name={one.label} text={one.label} note={one.note} />
									))}
								</CommandGroup>
								{groups.map((group) => (
									<CommandGroup key={group.id} id={group.id} heading={group.name}>
										{group.models.map((model) => (
											<Line
												key={model.id}
												id={model.id}
												name={model.label}
												text={`${model.label} ${model.name} ${group.name}`}
												note={about(model)}
											/>
										))}
									</CommandGroup>
								))}
							</CommandList>
						</Command>
					</div>
				</Dialog>
			</Popover>
		</PopoverTrigger>
	);
}

const Line = ({ id, name, text, note }: { id: string; name: string; text: string; note: string }) => (
	<CommandItem id={id} textValue={text} className="pointer-coarse:min-h-10">
		{({ isSelected }) => (
			<>
				<span className="wrap-anywhere grid min-w-0 flex-1">
					<Text slot="label">{name}</Text>
					<Text slot="description" className="text-muted-foreground text-xs">
						{note}
					</Text>
				</span>
				{isSelected && <CheckIcon aria-hidden />}
			</>
		)}
	</CommandItem>
);
