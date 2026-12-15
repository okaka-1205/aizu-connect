/* global self */
self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data?.json()?.data;
    if (!data || typeof data.tag !== "string" || typeof data.title !== "string")
      return;
    const url = new URL(data.url);
    if (
      url.origin !== self.location.origin ||
      url.pathname !== "/" ||
      !url.searchParams.has("push")
    )
      return;
    event.waitUntil(
      self.registration.showNotification(data.title, {
        body: "Aizu Connectで内容を確認できます。",
        tag: data.tag,
        data: { url: url.href },
      }),
    );
  } catch {
    return;
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const value = event.notification.data?.url;
  if (typeof value !== "string") return;
  const url = new URL(value, self.location.origin);
  if (url.origin === self.location.origin)
    event.waitUntil(self.clients.openWindow(url.href));
});
