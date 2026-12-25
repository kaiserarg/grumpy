// Shows the alerts that src/worker/alerts.ts sends, and opens the change when someone taps one.
// It approves nothing, and keeps nothing for use without a connection.
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => {
	const { title, text, path, workspaceId } = event.data.json();
	event.waitUntil(
		self.registration.showNotification(title, {
			body: text,
			icon: "/icon-512.png",
			// A new one takes the place of the last one, and still makes a sound.
			tag: workspaceId,
			renotify: true,
			data: { path },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const url = new URL(event.notification.data.path, self.location.origin);
	if (url.origin === self.location.origin) event.waitUntil(self.clients.openWindow(url.href));
});
