import { type ReactNode, useState } from "react";
import {
	Autocomplete,
	Collection,
	Dialog,
	DialogTrigger,
	Header,
	Input,
	Menu,
	MenuItem,
	MenuSection,
	Popover,
	SearchField,
	Text,
	useFilter,
} from "react-aria-components";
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
	const { contains } = useFilter({ sensitivity: "base" });
	const groups = [...props.usable.providers.values()]
		.map((provider) => ({
			id: `provider:${provider.id}`,
			name: provider.local ? `${provider.name}, on this machine` : provider.name,
			models: props.usable.list.filter((model) => model.provider === provider.id),
		}))
		.filter((group) => group.models.length);
	return (
		<DialogTrigger isOpen={open} onOpenChange={setOpen}>
			{props.button}
			<Popover className="popover chat-models" placement="top start">
				<Dialog aria-label={props.label}>
					{/* An empty search field would keep Escape for itself. */}
					<div
						onKeyDownCapture={(event) => {
							if (event.key !== "Escape") return;
							event.stopPropagation();
							setOpen(false);
						}}
					>
						<Autocomplete filter={contains}>
							<SearchField aria-label="Search models" autoFocus>
								<Input className="input" placeholder="Search models" />
							</SearchField>
							<Menu
								className="list"
								aria-label={props.label}
								selectionMode={props.value === undefined ? "none" : "single"}
								selectedKeys={props.value === undefined ? [] : [props.value]}
								onAction={(key) => {
									setOpen(false);
									props.onChoose(String(key));
								}}
								renderEmptyState={() => <p className="none">No model by that name.</p>}
							>
								<MenuSection id="first" aria-label="Automatic">
									<Collection items={props.first}>
										{(one) => (
											<MenuItem id={one.id} className="item" textValue={one.label}>
												<Text slot="label">{one.label}</Text>
												<Text slot="description" elementType="small">
													{one.note}
												</Text>
											</MenuItem>
										)}
									</Collection>
								</MenuSection>
								<Collection items={groups}>
									{(group) => (
										<MenuSection id={group.id}>
											<Header>{group.name}</Header>
											<Collection items={group.models}>
												{(model) => (
													<MenuItem
														id={model.id}
														className="item"
														textValue={`${model.label} ${model.name} ${group.name}`}
													>
														<Text slot="label">{model.label}</Text>
														<Text slot="description" elementType="small">
															{about(model)}
														</Text>
													</MenuItem>
												)}
											</Collection>
										</MenuSection>
									)}
								</Collection>
							</Menu>
						</Autocomplete>
					</div>
				</Dialog>
			</Popover>
		</DialogTrigger>
	);
}
