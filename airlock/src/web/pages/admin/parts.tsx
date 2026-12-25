import { ChevronRight, Search } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { ErrorNote, Loading } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fields, useApi } from "@/lib/hooks";
import type { List } from "../../../shared/admin";

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const dateTime = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

export function When({ at, time }: { at: number; time?: boolean }) {
	return (
		<time dateTime={new Date(at).toISOString()} className="tabular-nums">
			{(time ? dateTime : date).format(at)}
		</time>
	);
}

/** Searches the list below it. The text is in the address, so going back finds the same results. */
export function SearchField({ label }: { label: string }) {
	const [params, setParams] = useSearchParams();
	const q = params.get("q") ?? "";
	return (
		<search>
			<form
				key={q}
				className="flex gap-2"
				onSubmit={(e) => {
					const text = fields(e).q?.trim();
					const show = params.get("show");
					setParams({ ...(text && { q: text }), ...(show && { show }) });
				}}
			>
				<InputGroup>
					<InputGroupAddon>
						<Search aria-hidden />
					</InputGroupAddon>
					<InputGroupInput
						type="search"
						name="q"
						defaultValue={q}
						aria-label={label}
						placeholder={label}
						maxLength={254}
					/>
				</InputGroup>
				<Button type="submit" variant="outline">
					Search
				</Button>
			</form>
		</search>
	);
}

/** Narrows the list below it. The choice is in the address, like the search. "" stands for everything. */
export function ShowOnly({ label, options }: { label: string; options: Record<string, string> }) {
	const [params, setParams] = useSearchParams();
	const q = params.get("q");
	return (
		<ToggleGroup
			type="single"
			variant="outline"
			aria-label={label}
			value={params.get("show") ?? ""}
			onValueChange={(show) => setParams({ ...(q && { q }), ...(show && { show }) })}
			className="flex-wrap"
		>
			{Object.entries(options).map(([value, name]) => (
				<ToggleGroupItem key={value} value={value}>
					{name}
				</ToggleGroupItem>
			))}
		</ToggleGroup>
	);
}

/** A list from the API, a page at a time. Page and search text come from the address. */
export function PagedList<T extends { id: string | number }>({
	path,
	label,
	empty,
	children,
}: {
	path: string;
	label: string;
	empty: string;
	children: (item: T) => ReactNode;
}) {
	const [params, setParams] = useSearchParams();
	const q = params.get("q") ?? "";
	const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
	const show = params.get("show") ?? "";
	const query = new URLSearchParams({ q, show, page: `${page}` });
	const { data, error } = useApi<List<T>>(`${path}?${query}`);
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!data) return <Loading />;
	const go = (to: number) => {
		setParams({ ...(q && { q }), ...(show && { show }), ...(to > 1 && { page: `${to}` }) });
		window.scrollTo(0, 0);
	};
	return (
		<>
			{data.items.length ? (
				<ul aria-label={label} className="divide-y">
					{data.items.map((item) => (
						<li key={item.id}>{children(item)}</li>
					))}
				</ul>
			) : (
				<Empty>
					<EmptyHeader>
						<EmptyTitle>{q || show ? "No results" : empty}</EmptyTitle>
						{q && <EmptyDescription>Nothing matches “{q}”.</EmptyDescription>}
					</EmptyHeader>
				</Empty>
			)}
			{(page > 1 || data.more) && (
				<nav aria-label="Pages" className="flex items-center justify-between gap-2">
					<Button variant="outline" disabled={page === 1} onClick={() => go(page - 1)}>
						Newer
					</Button>
					<span className="text-sm text-muted-foreground tabular-nums">Page {page}</span>
					<Button variant="outline" disabled={!data.more} onClick={() => go(page + 1)}>
						Older
					</Button>
				</nav>
			)}
		</>
	);
}

/** A line in a list that opens something: what it is, a second line, and something at the end. */
export function RowLink({
	to,
	title,
	detail,
	end,
}: {
	to: string;
	title: ReactNode;
	detail: ReactNode;
	end?: ReactNode;
}) {
	return (
		<Link
			to={to}
			className="-mx-2 flex min-h-14 items-center gap-3 rounded-md px-2 py-2 text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
		>
			<span className="grid min-w-0 flex-1 gap-0.5">
				<span className="truncate font-medium">{title}</span>
				<span className="truncate text-muted-foreground">{detail}</span>
			</span>
			<span className="flex shrink-0 items-center gap-2 text-muted-foreground">{end}</span>
			<ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
		</Link>
	);
}

/** Facts about one thing, as pairs of a name and a value. */
export function Facts({ children }: { children: ReactNode }) {
	return <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2">{children}</dl>;
}
export function Fact({ name, children }: { name: string; children: ReactNode }) {
	return (
		<div className="min-w-0 space-y-0.5">
			<dt className="text-muted-foreground">{name}</dt>
			<dd className="wrap-anywhere">{children}</dd>
		</div>
	);
}
