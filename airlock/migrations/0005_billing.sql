CREATE TABLE billing_customers (
	workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
	customer_id TEXT NOT NULL UNIQUE,
	-- The Checkout page made last. It is closed before another is made, so nobody pays twice.
	checkout_id TEXT
);

-- What Stripe last said about each subscription. Only billing.ts writes here.
CREATE TABLE subscriptions (
	id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	plan TEXT NOT NULL,
	interval TEXT NOT NULL,
	status TEXT NOT NULL,
	renews_at INTEGER,
	ends_at INTEGER,
	payment_problem INTEGER NOT NULL DEFAULT 0,
	-- When we asked Stripe, so an older answer never replaces a newer one.
	asked_at INTEGER NOT NULL
);
CREATE INDEX subscriptions_workspace ON subscriptions(workspace_id);

-- One row for each paying workspace. No row means the free plan.
CREATE VIEW workspace_plans AS
	SELECT workspace_id, plan, status, payment_problem FROM (
		SELECT *, row_number() OVER (PARTITION BY workspace_id ORDER BY asked_at DESC, id) AS place
		FROM subscriptions WHERE status IN ('active', 'trialing', 'past_due')
	) WHERE place = 1;

-- Webhook events that were handled, so a second delivery does nothing.
CREATE TABLE stripe_events (
	id TEXT PRIMARY KEY,
	handled_at INTEGER NOT NULL
);
CREATE INDEX stripe_events_handled ON stripe_events(handled_at);
