import { useDeferredValue, useState } from "react";
import { Link } from "react-router";
import type { Model, Provider } from "../../../shared/model.ts";
import { count, short } from "../../lib/words.ts";
import { Button, Choice, Empty, Field, Page, Switch } from "../../ui/index.tsx";
import { act, can, patchModel, price } from "./data.ts";

const atOnce = 100;

/** Everything one provider has: search it, turn models on and off, correct them. */
/** Two digits after the point at least, so that the points stand under each other. */
const inColumn = (dollars: number | null) =>
	dollars !== null && (!dollars || dollars >= 0.1) ? dollars.toFixed(2) : price(dollars);

export function OneProvider(props: { provider: Provider; models: Model[]; onEdit: (model: Model) => void }) {
	const { provider } = props;
	const mine = props.models.filter((model) => model.provider === provider.id);
	const on = mine.filter((model) => model.enabled).length;
	const [which, setWhich] = useState<"all" | "on">("all");
	const [text, setText] = useState("");
	const [limit, setLimit] = useState(atOnce);
	const words = useDeferredValue(text).toLowerCase().split(/\s+/).filter(Boolean);
	const found = mine
		.filter((model) => {
			const inside = `${model.label} ${model.name}`.toLowerCase();
			return (which === "all" || model.enabled) && words.every((word) => inside.includes(word));
		})
		.sort((a, b) => +b.enabled - +a.enabled || a.label.localeCompare(b.label, "en", { numeric: true }));
	return (
		<Page
			title={provider.name}
			tools={
				<Link to="/models" className="models-back">
					All models
				</Link>
			}
		>
			<div className="models-find">
				<Field label="Search" type="search" value={text} onChange={setText} placeholder="Name of a model" />
				<Choice
					label="Which models"
					value={which}
					onChange={setWhich}
					options={[
						{ id: "all", label: `All ${count(mine.length)}` },
						{ id: "on", label: `On ${count(on)}` },
					]}
				/>
			</div>
			{found.length === 0 ? (
				<Empty>
					{mine.length === 0
						? `${provider.name} hasn't listed any models yet.`
						: words.length
							? `No model matches "${text.trim()}".`
							: "None of its models is on."}
				</Empty>
			) : (
				<div className="table-wrap">
					<table className="table models-list">
						<thead>
							<tr>
								<th>Model</th>
								<th className="num">Reads, tokens</th>
								{!provider.local && <th className="num">In, $ per million</th>}
								{!provider.local && <th className="num">Out, $ per million</th>}
								<th className="can">Can use</th>
								<th>
									<span className="sr">Change it</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{found.slice(0, limit).map((model) => (
								<tr key={model.id}>
									<td>
										<Switch on={model.enabled} onChange={(enabled) => act(patchModel(model.id, { enabled }))}>
											<span className="name">
												<strong>{model.label}</strong>
												{model.name !== model.label && <small className="mono">{model.name}</small>}
											</span>
										</Switch>
									</td>
									<td className="num">{short(model.context)}</td>
									{!provider.local && <td className="num">{inColumn(model.price.input)}</td>}
									{!provider.local && <td className="num">{inColumn(model.price.output)}</td>}
									<td className="can">{can(model)}</td>
									<td className="num">
										<Button small onPress={() => props.onEdit(model)} aria-label={`Edit ${model.label}`}>
											{model.edited ? "Edited" : "Edit"}
										</Button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{found.length > limit && (
				<div>
					<Button onPress={() => setLimit(limit + atOnce)}>
						Show more of the {count(found.length - limit)} left
					</Button>
				</div>
			)}
		</Page>
	);
}
