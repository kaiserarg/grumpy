export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

/** Calls the API and returns its JSON. Throws an ApiError whose message can be shown to the person. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
	const response = await fetch(`/api${path}`, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	}).catch(() => {
		throw new ApiError(0, "Can't reach the server. Check your connection.");
	});
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw new ApiError(response.status, data.error ?? "Something went wrong");
	return data as T;
}
