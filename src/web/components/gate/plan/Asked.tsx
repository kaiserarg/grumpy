import type { ReactNode } from "react";
import { type Cell, type Condition, KINDS, type Operation } from "../../../../gate/operations";
import { Exact } from "./Exact";

const WORDS: Partial<Record<Condition["is"], string>> = {
	in: "is one of",
	null: "is NULL",
	"not null": "is not NULL",
};

const NAMES: Record<string, string> = {
	path: "Path",
	offset: "From byte",
	length: "Bytes",
	container: "Container",
	lines: "Lines",
	database: "Database",
	sql: "Query",
};

const show = (value: Cell | Cell[]): string =>
	Array.isArray(value) ? value.map(show).join(", ") : JSON.stringify(value);

const Text = ({ children }: { children: string }) => (
	<Exact className="font-mono text-[0.92em]">{children}</Exact>
);

/** The request itself, field by field, as the server got it. */
export function Asked({ operation }: { operation: Operation }) {
	const facts = factsOf(operation);
	return (
		<dl className="divide-y border-y text-sm">
			{facts.map(([name, value]) => (
				<div key={name} className="grid grid-cols-[6.5rem_1fr] gap-3 py-2">
					<dt className="text-muted-foreground">{name}</dt>
					<dd className="min-w-0">{value}</dd>
				</div>
			))}
		</dl>
	);
}

function factsOf(operation: Operation): [string, ReactNode][] {
	switch (operation.kind) {
		case "file.write":
		case "file.edit":
		case "file.delete":
			return [["File", <Text key="path">{operation.path}</Text>]];
		case "container.start":
		case "container.stop":
		case "container.restart":
			return [["Container", <Text key="container">{operation.container}</Text>]];
		case "database.update":
		case "database.delete":
		case "database.insert": {
			const { database, table } = operation;
			const facts: [string, ReactNode][] = [
				["Database", <Text key="database">{database}</Text>],
				["Table", <Text key="table">{`${table.schema}.${table.name}`}</Text>],
			];
			if ("where" in operation)
				facts.push(["Rows where", <Where key="where" all={operation.where} />]);
			if ("set" in operation) {
				facts.push([
					"Set",
					<ul key="set" className="space-y-1">
						{Object.entries(operation.set).map(([column, value]) => (
							<li key={column}>
								<Text>{column}</Text> to <Text>{show(value)}</Text>
							</li>
						))}
					</ul>,
				]);
			}
			return facts;
		}
		case "undo":
			return [["Undoes", <Text key="undoes">{operation.operationId}</Text>]];
		default: {
			const { kind, ...fields } = operation;
			return [
				["Request", KINDS[kind].label],
				...Object.entries(fields).map(([name, value]): [string, ReactNode] => [
					NAMES[name] ?? name,
					<Exact key={name} keep={"\n\t"} className="font-mono text-[0.92em] whitespace-pre-wrap">
						{String(value)}
					</Exact>,
				]),
			];
		}
	}
}

function Where({ all }: { all: Condition[] }) {
	return (
		<ul className="space-y-1">
			{all.map(({ column, is, value }, index) => (
				<li key={index}>
					{index > 0 && "and "}
					<Text>{column}</Text> {WORDS[is] ?? is}{" "}
					{value !== undefined && <Text>{show(value)}</Text>}
				</li>
			))}
		</ul>
	);
}
