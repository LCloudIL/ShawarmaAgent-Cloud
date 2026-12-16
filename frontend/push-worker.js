self.addEventListener("push", (event) => {
  const status = event.data?.text();
  const bodies = {
    done: "Task completed.",
    failed: "Failed to complete the task.",
    task_done: "Long task completed.",
    task_failed: "Long task failed with an error.",
    service_down: "The 24/7 service crashed and is restarting.",
    approval: "Action approval required.",
    health: "Health check found a problem.",
  };
  const body = bodies[status] || "Open the app.";
  event.waitUntil(
    self.registration.showNotification("Task notification", {
      body,
      icon: "/icon-192.png",
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const home = windows.find(
        (w) =>
          new URL(w.url).origin === self.location.origin &&
          new URL(w.url).pathname === "/",
      );
      return home ? home.focus() : self.clients.openWindow("/");
    })(),
  );
});
