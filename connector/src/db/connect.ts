import pg from "pg";

/** The database stopped working for us: the time was up, or the operation was called off. */
export class Stopped extends Error {}

/** Every value stays the text the database wrote, so nothing is rounded or changed on the way. */
const asText = {
	getTypeParser: () => (value: unknown) => value,
} as unknown as pg.CustomTypesConfig;

const makeClient = (url: string, milliseconds: number) =>
	new pg.Client({
		connectionString: url,
		connectionTimeoutMillis: milliseconds,
		types: asText,
		application_name: "airlock",
		keepAlive: true,
	});

/**
 * Opens a connection for one operation, and closes it whatever happens. Nothing done to a session, such as
 * a setting or an advisory lock, is left for the next one.
 *
 * After `seconds`, or when `signal` aborts, the query is canceled in the database itself, and this throws
 * `Stopped`. The clock is ours, because a query can change its own statement_timeout.
 */
export async function withClient<T>(
	url: string,
	{ signal, seconds }: { signal?: AbortSignal | undefined; seconds: number },
	work: (client: pg.Client) => Promise<T>,
): Promise<T> {
	const ends = AbortSignal.timeout(seconds * 1000);
	const stop = signal ? AbortSignal.any([signal, ends]) : ends;
	const why = () =>
		new Stopped(ends.aborted ? `Stopped after ${seconds} seconds` : "Stopped before it finished");
	if (stop.aborted) throw why();

	const client = makeClient(url, seconds * 1000);
	// A dropped connection also fails the query that was running. Without a listener it ends the process.
	client.on("error", () => {});
	let stopping: Promise<void> | undefined;
	let pid: string | undefined;
	const stopped = new Promise<never>((_, reject) => {
		stop.addEventListener(
			"abort",
			() => {
				stopping = pid ? cancel(url, pid) : Promise.resolve();
				reject(why());
			},
			{ once: true },
		);
	});
	// Handled below by the race. This is for when the race is already over.
	stopped.catch(() => {});

	const working = (async () => {
		try {
			await client.connect();
		} catch (error) {
			throw new Error(`Couldn't connect to the database (${codeOf(error)})`);
		}
		const { rows } = await client.query<{ pid: string }>("SELECT pg_backend_pid() AS pid");
		pid = rows[0]?.pid;
		if (stop.aborted) throw why();
		return work(client);
	})();
	try {
		return await Promise.race([working, stopped]);
	} finally {
		working.catch(() => {});
		await stopping;
		await close(client);
	}
}

/** Only the code: the message can hold the database's address, which stays on this server. */
const codeOf = (error: unknown) =>
	error instanceof Error && "code" in error ? String(error.code) : "no answer in time";

/** Cancels, and ends the connection if the query is still running a moment later. */
async function cancel(url: string, pid: string) {
	const client = makeClient(url, 3000);
	client.on("error", () => {});
	try {
		await client.connect();
		await client.query("SELECT pg_cancel_backend($1::int)", [pid]);
		await client.query("SELECT pg_sleep(0.2)");
		await client.query(
			"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid = $1::int AND state = 'active'",
			[pid],
		);
	} catch {
		// Closing the connection and statement_timeout are what is left.
	} finally {
		await close(client);
	}
}

/** Says goodbye, but doesn't wait for a database that has stopped answering. */
async function close(client: pg.Client) {
	const ended = client.end().catch(() => {});
	await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 500))]);
	(
		client as unknown as { connection: { stream: { destroy: () => void } } }
	).connection.stream.destroy();
}
