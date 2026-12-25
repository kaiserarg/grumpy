-- A cost that isn't known must not look like $0, so rows say so, and the sums say how many there were.
ALTER TABLE ledger ADD COLUMN unpriced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_hours ADD COLUMN unpriced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE quota_holds ADD COLUMN unpriced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN unpriced INTEGER NOT NULL DEFAULT 0;

DROP TRIGGER ledger_hours_add;
DROP TRIGGER ledger_hours_remove;
DROP TRIGGER ledger_hours_change;
-- As in 0002_quota.sql, with `unpriced`.
CREATE TRIGGER ledger_hours_add AFTER INSERT ON ledger BEGIN
	INSERT INTO usage_hours (hour, source, provider, model, who_type, who_id, project, requests, failed,
		input, output, cache_read, cache_write, cost, paid_cost, unpriced)
	VALUES (
		substr(new.at, 1, 13), new.source, new.provider, new.model, new.who_type,
		iif(new.who_type = 'app', new.who_id, ''), coalesce(new.project, ''),
		new.status <> 'error', new.status = 'error', new.input, new.output, new.cache_read, new.cache_write,
		new.cost, new.cost * new.paid, new.unpriced)
	ON CONFLICT DO UPDATE SET
		requests = requests + excluded.requests, failed = failed + excluded.failed,
		input = input + excluded.input, output = output + excluded.output,
		cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write,
		cost = cost + excluded.cost, paid_cost = paid_cost + excluded.paid_cost,
		unpriced = unpriced + excluded.unpriced;
END;
CREATE TRIGGER ledger_hours_remove AFTER DELETE ON ledger BEGIN
	UPDATE usage_hours SET
		requests = requests - (old.status <> 'error'), failed = failed - (old.status = 'error'),
		input = input - old.input, output = output - old.output,
		cache_read = cache_read - old.cache_read, cache_write = cache_write - old.cache_write,
		cost = cost - old.cost, paid_cost = paid_cost - old.cost * old.paid,
		unpriced = unpriced - old.unpriced
	WHERE hour = substr(old.at, 1, 13) AND source = old.source AND provider = old.provider AND model = old.model
		AND who_type = old.who_type AND who_id = iif(old.who_type = 'app', old.who_id, '')
		AND project = coalesce(old.project, '');
END;
CREATE TRIGGER ledger_hours_change
AFTER UPDATE OF at, input, output, cache_read, cache_write, cost, paid, status, unpriced ON ledger
WHEN substr(old.at, 1, 13) = substr(new.at, 1, 13) BEGIN
	UPDATE usage_hours SET
		requests = requests - (old.status <> 'error') + (new.status <> 'error'),
		failed = failed - (old.status = 'error') + (new.status = 'error'),
		input = input - old.input + new.input, output = output - old.output + new.output,
		cache_read = cache_read - old.cache_read + new.cache_read,
		cache_write = cache_write - old.cache_write + new.cache_write,
		cost = cost - old.cost + new.cost, paid_cost = paid_cost - old.cost * old.paid + new.cost * new.paid,
		unpriced = unpriced - old.unpriced + new.unpriced
	WHERE hour = substr(old.at, 1, 13) AND source = old.source AND provider = old.provider AND model = old.model
		AND who_type = old.who_type AND who_id = iif(old.who_type = 'app', old.who_id, '')
		AND project = coalesce(old.project, '');
END;

-- Rows from before: used something in the cloud, cost nothing, and there is no price to say that is right.
UPDATE ledger SET unpriced = 1
WHERE cost = 0 AND input + output + cache_read + cache_write > 0
	AND (paid = 1 OR source <> 'hub') -- the rest ran on this machine
	AND model NOT IN (SELECT id FROM models WHERE price_input IS NOT NULL AND price_output IS NOT NULL);
