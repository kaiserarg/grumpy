import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { ErrorNote, Loading } from "@/components/app";
import { SettingsPage } from "@/components/SettingsLayout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { api } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import {
	type Billing as BillingState,
	FREE,
	formatPrice,
	type Interval,
	LIMIT_LABELS,
	type LimitName,
	PLANS,
	type Plan,
	planById,
	priceOf,
} from "../../shared/plans";

const LIMITS = Object.keys(LIMIT_LABELS) as LimitName[];
const day = (time: number) => new Date(time).toLocaleDateString(undefined, { dateStyle: "long" });

export function Billing() {
	const workspace = useWorkspace();
	const path = `/workspaces/${workspace.id}/billing`;
	const { data, error, reload } = useApi<BillingState>(path);
	const isOwner = workspace.role === "owner";
	const back = useReturn(path, reload);
	const leave = useAction(async (action: "checkout" | "portal", body?: object) => {
		const { url } = await api<{ url: string }>("POST", `${path}/${action}`, body);
		location.assign(url);
		// The buttons stay off while the browser leaves for Stripe.
		await new Promise((resolve) => setTimeout(resolve, 10_000));
	});
	const canChange = isOwner && data?.configured && !back.checking;
	// While a subscription is ending or unpaid, that comes first, and Stripe's own pages settle it.
	const isPaying = data?.plan !== FREE.id;
	const canPick = canChange && !(data.subscribed && (data.endsAt || !isPaying));
	return (
		<SettingsPage title="Billing">
			<ErrorNote>{error?.message ?? leave.error ?? back.error}</ErrorNote>
			{!data && !error && <Loading />}
			{back.checking && (
				<p role="status" className="text-sm text-muted-foreground">
					Checking with Stripe…
				</p>
			)}
			{data && (
				<>
					{!data.configured && (
						<Alert>
							<AlertTitle>Billing isn't set up yet</AlertTitle>
							<AlertDescription>
								Plans can't be bought right now. Everything on the {planById(data.plan).name} plan
								works.
							</AlertDescription>
						</Alert>
					)}
					{data.paymentProblem && (
						<Alert variant="destructive">
							<AlertTitle>We couldn't collect your last payment</AlertTitle>
							<AlertDescription>
								{isOwner
									? `Update your payment details to ${isPaying ? "keep your plan" : "get your plan back"}.`
									: "The workspace's owner needs to update the payment details."}
							</AlertDescription>
							{canChange && (
								<Button
									size="sm"
									className="mt-2 w-fit"
									disabled={leave.busy}
									onClick={() => leave.run("portal")}
								>
									Update payment details
								</Button>
							)}
						</Alert>
					)}
					<CurrentPlan
						billing={data}
						onManage={canChange && data.hasCustomer ? () => leave.run("portal") : undefined}
						busy={leave.busy}
					/>
					{!isOwner && (
						<p className="text-sm text-muted-foreground">
							Only the workspace's owner can change the plan.
						</p>
					)}
					{canPick && (
						<Plans
							billing={data}
							busy={leave.busy}
							onPick={(plan, interval) => {
								// The free plan is no plan at Stripe: the way there is to cancel, in the portal.
								if (plan.id === FREE.id) return leave.run("portal");
								const change = { plan: plan.id, interval };
								return leave.run(data.subscribed ? "portal" : "checkout", change);
							}}
						/>
					)}
				</>
			)}
		</SettingsPage>
	);
}

/** When the owner comes back from Stripe, asks what changed there, once, and says so. */
function useReturn(path: string, reload: () => Promise<void>) {
	const [params, setParams] = useSearchParams();
	const from = params.has("checkout") ? "checkout" : params.has("portal") ? "portal" : null;
	const { run, busy, error } = useAction(async (paid: boolean) => {
		const billing = await api<BillingState>("POST", `${path}/refresh`);
		await reload();
		if (!paid) return;
		const once = { id: "billing" };
		if (billing.subscribed)
			toast.success(`You're on the ${planById(billing.plan).name} plan`, once);
		else toast("Your payment is being processed. The plan changes when it is through.", once);
	});
	// Only the address starts this.
	useEffect(() => {
		if (!from) return;
		setParams({}, { replace: true });
		run(from === "checkout");
	}, [from]);
	return { checking: busy, error };
}

function CurrentPlan({
	billing,
	onManage,
	busy,
}: {
	billing: BillingState;
	onManage?: () => void;
	busy: boolean;
}) {
	const plan = planById(billing.plan);
	const paid = plan.id !== FREE.id;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<h3>{plan.name} plan</h3>
					{billing.status === "trialing" && <Badge variant="secondary">Trial</Badge>}
					{billing.endsAt && <Badge variant="secondary">Cancelled</Badge>}
				</CardTitle>
				<CardDescription>
					{paid && billing.interval
						? `${formatPrice(priceOf(plan, billing.interval))} a ${billing.interval}. `
						: "Free of charge."}
					{paid && billing.endsAt
						? `Ends on ${day(billing.endsAt)}, then the workspace goes to the ${FREE.name} plan. Renew it under “Manage billing” to keep it or change it.`
						: paid && billing.renewsAt && `Renews on ${day(billing.renewsAt)}.`}
				</CardDescription>
				{onManage && (
					<CardAction>
						<Button variant="outline" size="sm" disabled={busy} onClick={onManage}>
							Manage billing
						</Button>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="space-y-4">
				{LIMITS.map((name) => (
					<Usage key={name} name={name} used={billing.usage[name]} allowed={plan.limits[name]} />
				))}
			</CardContent>
		</Card>
	);
}

function Usage({ name, used, allowed }: { name: LimitName; used: number; allowed: number }) {
	const label = name[0]?.toUpperCase() + name.slice(1);
	return (
		<div className="space-y-2">
			<div className="flex justify-between gap-2">
				<span>{label}</span>
				<span className="text-muted-foreground tabular-nums">
					{used} of {allowed}
				</span>
			</div>
			<Progress
				aria-label={`${label} used`}
				value={Math.min(100, (used / allowed) * 100)}
				aria-valuetext={`${used} of ${allowed}`}
			/>
			{used > allowed && (
				<p className="text-muted-foreground">
					That's more than the plan allows. Everyone stays, but nobody new can join.
				</p>
			)}
		</div>
	);
}

function Plans({
	billing,
	busy,
	onPick,
}: {
	billing: BillingState;
	busy: boolean;
	onPick: (plan: Plan, interval: Interval) => void;
}) {
	// The pricing page passes on what the person looked at there.
	const [params] = useSearchParams();
	const [interval, setInterval] = useState<Interval>(
		billing.interval ?? (params.get("interval") === "year" ? "year" : "month"),
	);
	return (
		<section aria-labelledby="plans" className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h3 id="plans" className="font-medium">
					Plans
				</h3>
				<ToggleGroup
					type="single"
					variant="outline"
					spacing={0}
					aria-label="How often to pay"
					value={interval}
					onValueChange={(value) => value && setInterval(value as Interval)}
				>
					<ToggleGroupItem value="month" className="px-3!">
						Monthly
					</ToggleGroupItem>
					<ToggleGroupItem value="year" className="px-3!">
						Yearly
					</ToggleGroupItem>
				</ToggleGroup>
			</div>
			<ul className="grid gap-4 lg:grid-cols-3">
				{PLANS.map((plan) => {
					const isPlan = plan.id === billing.plan;
					const isCurrent = isPlan && (plan.id === FREE.id || interval === billing.interval);
					return (
						<li key={plan.id}>
							<Card className="h-full">
								<CardHeader>
									<CardTitle>
										<h4>{plan.name}</h4>
									</CardTitle>
									<CardDescription>
										<p>{plan.description}</p>
										<span className="text-2xl font-semibold text-foreground">
											{formatPrice(priceOf(plan, interval))}
										</span>
										{plan.id !== FREE.id && ` a ${interval}`}
									</CardDescription>
								</CardHeader>
								<CardContent className="flex-1">
									<ul className="space-y-1">
										{LIMITS.map((name) => (
											<li key={name} className="flex items-center gap-2">
												<Check className="size-4 text-muted-foreground" aria-hidden />
												{LIMIT_LABELS[name](plan.limits[name])}
											</li>
										))}
									</ul>
								</CardContent>
								<CardFooter>
									<Button
										className="w-full"
										variant={isCurrent || plan.id === FREE.id ? "outline" : "default"}
										disabled={isCurrent || busy}
										onClick={() => onPick(plan, interval)}
									>
										{isCurrent
											? "Current plan"
											: isPlan
												? `Pay by the ${interval}`
												: `Switch to ${plan.name}`}
									</Button>
								</CardFooter>
							</Card>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
