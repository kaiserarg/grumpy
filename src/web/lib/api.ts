export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

export const SIGNED_OUT = "signed-out";

const offline = () => {
	throw new ApiError(0, "Can't reach the server. Check your connection.");
};

async function request(method: string, path: string, body?: unknown) {
	const response = await fetch(`/api${path}`, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	}).catch(offline);
	if (response.ok) return response;
	// The session ended, so MeProvider asks again who is signed in. These two answer 401 normally.
	if (response.status === 401 && path !== "/auth/me" && path !== "/auth/login") {
		window.dispatchEvent(new Event(SIGNED_OUT));
	}
	const data = await response.json().catch(() => ({}));
	throw new ApiError(response.status, data.error ?? "Something went wrong");
}

/** Calls the API and returns its JSON. Throws an ApiError whose message can be shown to the person. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
	const response = await request(method, path, body);
	return (await response.json().catch(() => ({}))) as T;
}

/** Gets a file from the API. Fails, instead of giving half a file, if the connection breaks. */
export async function apiFile(path: string) {
	const response = await request("GET", path);
	return response.blob().catch(offline);
}
