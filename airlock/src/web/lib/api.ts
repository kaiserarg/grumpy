export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

/** Sent when an answer doesn't fit what the page thinks this person may do, so MeProvider asks again. */
export const ACCESS_CHANGED = "access-changed";

function saysAccessChanged(status: number, path: string) {
	// The session ended. These two answer 401 normally.
	if (status === 401) return path !== "/auth/me" && path !== "/auth/login";
	// The workspace is gone, or their role in it changed.
	return (status === 403 || status === 404) && path.startsWith("/workspaces/");
}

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
	if (saysAccessChanged(response.status, path)) window.dispatchEvent(new Event(ACCESS_CHANGED));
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

/** Signs out and opens `path` with a full load, so nothing of this person is left for whoever signs in next. */
export async function signOut(path = "/login") {
	await api("POST", "/auth/logout");
	location.assign(path);
}
