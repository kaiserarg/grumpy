import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ErrorNote, Loading } from "@/components/app";
import { SettingsPage } from "@/components/SettingsLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { useApi } from "@/lib/hooks";
import type { Overview as Numbers } from "../../../shared/admin";
import { RowLink } from "./parts";

const number = new Intl.NumberFormat("en");
const dayFormat = new Intl.DateTimeFormat("en", {
	day: "numeric",
	month: "short",
	timeZone: "UTC",
});
const dayName = (day: string) => dayFormat.format(new Date(day));

export function Overview() {
	const { data, error } = useApi<Numbers>("/admin/overview");
	return (
		<SettingsPage title="Overview">
			<ErrorNote>{error?.message}</ErrorNote>
			{!data && !error && <Loading />}
			{data && (
				<>
					<dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
						<Figure name="People" value={data.people} />
						<Figure name="Workspaces" value={data.workspaces} />
						<Figure name="Active in the last 7 days" value={data.active} />
						<Figure name="Paying workspaces" value={data.paying} />
					</dl>
					<Trouble numbers={data} />
					<SignUps days={data.signups} />
				</>
			)}
		</SettingsPage>
	);
}

function Figure({ name, value }: { name: string; value: number }) {
	return (
		<div className="flex flex-col justify-between gap-2 rounded-xl border bg-card p-4">
			<dt className="text-sm text-muted-foreground">{name}</dt>
			<dd className="text-2xl font-semibold">{number.format(value)}</dd>
		</div>
	);
}

/** Only there when something is wrong, so it stays worth reading. */
function Trouble({ numbers }: { numbers: Numbers }) {
	const { openMessages, failedEmails, paymentProblems, problems } = numbers;
	if (!openMessages && !failedEmails && !paymentProblems && !problems) return null;
	return (
		<section aria-labelledby="trouble" className="space-y-1">
			<h3 id="trouble" className="font-medium">
				Needs attention
			</h3>
			<ul className="divide-y">
				{openMessages > 0 && (
					<li>
						<RowLink
							to="/admin/messages"
							title={count(openMessages, "message", "messages")}
							detail="From the contact page, not done yet"
						/>
					</li>
				)}
				{failedEmails > 0 && (
					<li>
						<RowLink
							to="/admin/emails?show=failed"
							title={count(failedEmails, "email", "emails")}
							detail="Couldn't be sent in the last 30 days"
						/>
					</li>
				)}
				{paymentProblems > 0 && (
					<li>
						<RowLink
							to="/admin/workspaces?show=problem"
							title={count(paymentProblems, "workspace", "workspaces")}
							detail="A payment failed or needs the customer to act"
						/>
					</li>
				)}
				{problems > 0 && (
					<li>
						<RowLink
							to="/admin/problems"
							title={count(problems, "error in the app", "errors in the app")}
							detail="People ran into it, and it isn't marked as fixed"
						/>
					</li>
				)}
			</ul>
		</section>
	);
}

const count = (n: number, one: string, many: string) =>
	`${number.format(n)} ${n === 1 ? one : many}`;

function SignUps({ days }: { days: Numbers["signups"] }) {
	const total = days.reduce((sum, { count }) => sum + count, 0);
	return (
		<Card>
			<CardHeader>
				<CardTitle>Sign-ups per day</CardTitle>
				<CardDescription>
					{number.format(total)} in the last 30 days. Days start at midnight UTC.
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<ChartContainer
					config={{ count: { label: "Sign-ups", color: "var(--chart-2)" } }}
					className="aspect-auto h-52 w-full"
				>
					<BarChart data={days} margin={{ left: 0, right: 0 }} barCategoryGap={2}>
						<CartesianGrid vertical={false} />
						<XAxis
							dataKey="day"
							tickFormatter={dayName}
							tickLine={false}
							axisLine={false}
							minTickGap={32}
						/>
						<YAxis
							allowDecimals={false}
							tickLine={false}
							axisLine={false}
							width={36}
							tickFormatter={(value: number) => number.format(value)}
						/>
						<ChartTooltip
							content={
								<ChartTooltipContent
									labelFormatter={(_, payload) => dayName(payload[0]?.payload.day)}
								/>
							}
						/>
						<Bar
							dataKey="count"
							fill="var(--color-count)"
							radius={[4, 4, 0, 0]}
							maxBarSize={24}
							isAnimationActive={false}
						/>
					</BarChart>
				</ChartContainer>
				<details className="text-sm">
					<summary className="w-fit cursor-pointer rounded-sm text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
						Show as a table
					</summary>
					<Table className="mt-2">
						<TableHeader>
							<TableRow>
								<TableHead>Day</TableHead>
								<TableHead className="text-right">Sign-ups</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{days.toReversed().map(({ day, count }) => (
								<TableRow key={day}>
									<TableCell>{dayName(day)}</TableCell>
									<TableCell className="text-right tabular-nums">{number.format(count)}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</details>
			</CardContent>
		</Card>
	);
}
