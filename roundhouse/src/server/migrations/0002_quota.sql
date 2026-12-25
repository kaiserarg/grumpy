-- The ledger summed by hour, so a quota over a month or a chart over a year doesn't read every request.
-- Triggers keep it, so nothing that writes to the ledger has to remember to.
CREATE TABLE usage_hours (
	hour TEXT NOT NULL, -- 2026-12-25T09, UTC
	source TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
	who_type TEXT NOT NULL,
	who_id TEXT NOT NULL, -- only for apps; '' for the rest, or every conversation would get rows of its own
	project TEXT NOT NULL, -- '' for none
	requests INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
	input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
	cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0,
	cost REAL NOT NULL DEFAULT 0, paid_cost REAL NOT NULL DEFAULT 0,
	PRIMARY KEY (hour, source, provider, model, who_type, who_id, project)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER ledger_hours_add AFTER INSERT ON ledger BEGIN
	INSERT INTO usage_hours VALUES (
		substr(new.at, 1, 13), new.source, new.provider, new.model, new.who_type,
		iif(new.who_type = 'app', new.who_id, ''), coalesce(new.project, ''),
		new.status <> 'error', new.status = 'error', new.input, new.output, new.cache_read, new.cache_write,
		new.cost, new.cost * new.paid)
	ON CONFLICT DO UPDATE SET
		requests = requests + excluded.requests, failed = failed + excluded.failed,
		input = input + excluded.input, output = output + excluded.output,
		cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write,
		cost = cost + excluded.cost, paid_cost = paid_cost + excluded.paid_cost;
END;
CREATE TRIGGER ledger_hours_remove AFTER DELETE ON ledger BEGIN
	UPDATE usage_hours SET
		requests = requests - (old.status <> 'error'), failed = failed - (old.status = 'error'),
		input = input - old.input, output = output - old.output,
		cache_read = cache_read - old.cache_read, cache_write = cache_write - old.cache_write,
		cost = cost - old.cost, paid_cost = paid_cost - old.cost * old.paid
	WHERE hour = substr(old.at, 1, 13) AND source = old.source AND provider = old.provider AND model = old.model
		AND who_type = old.who_type AND who_id = iif(old.who_type = 'app', old.who_id, '')
		AND project = coalesce(old.project, '');
END;
-- A finished row isn't changed, except by a log reader that finds a fuller count of the same message.
CREATE TRIGGER ledger_hours_change AFTER UPDATE OF at, input, output, cache_read, cache_write, cost, paid, status ON ledger
WHEN substr(old.at, 1, 13) = substr(new.at, 1, 13) BEGIN
	UPDATE usage_hours SET
		requests = requests - (old.status <> 'error') + (new.status <> 'error'),
		failed = failed - (old.status = 'error') + (new.status = 'error'),
		input = input - old.input + new.input, output = output - old.output + new.output,
		cache_read = cache_read - old.cache_read + new.cache_read,
		cache_write = cache_write - old.cache_write + new.cache_write,
		cost = cost - old.cost + new.cost, paid_cost = paid_cost - old.cost * old.paid + new.cost * new.paid
	WHERE hour = substr(old.at, 1, 13) AND source = old.source AND provider = old.provider AND model = old.model
		AND who_type = old.who_type AND who_id = iif(old.who_type = 'app', old.who_id, '')
		AND project = coalesce(old.project, '');
END;
CREATE TRIGGER ledger_hours_fixed BEFORE UPDATE ON ledger
WHEN substr(old.at, 1, 13) <> substr(new.at, 1, 13) OR old.source <> new.source OR old.provider <> new.provider
	OR old.model <> new.model OR old.who_type <> new.who_type OR old.who_id <> new.who_id
	OR old.project IS NOT new.project
BEGIN
	SELECT raise(ABORT, 'A ledger row can not move to another hour, model or owner. Delete it and add it again.');
END;

INSERT INTO usage_hours
SELECT substr(at, 1, 13), source, provider, model, who_type, iif(who_type = 'app', who_id, ''), coalesce(project, ''),
	sum(status <> 'error'), sum(status = 'error'), sum(input), sum(output), sum(cache_read), sum(cache_write),
	sum(cost), sum(cost * paid)
FROM ledger GROUP BY 1, 2, 3, 4, 5, 6, 7;

-- What requests that are still running are expected to use. A row left over from a crash becomes a ledger row.
CREATE TABLE quota_holds (
	id INTEGER PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'hub',
	provider TEXT NOT NULL, model TEXT NOT NULL, who_type TEXT NOT NULL, who_id TEXT NOT NULL, project TEXT,
	kind TEXT, mode TEXT,
	input INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL NOT NULL, paid INTEGER NOT NULL
) STRICT;

ALTER TABLE quotas ADD COLUMN reported_at TEXT;
ALTER TABLE quotas ADD COLUMN warned TEXT; -- the window it warned about, so it warns once
ALTER TABLE projects ADD COLUMN mode TEXT; -- null: the hub's
