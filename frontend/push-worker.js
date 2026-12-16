self.addEventListener("push", (event) => {
  const status = event.data?.text();
  const bodies = {
    done: "Задача завершена.",
    failed: "Не удалось завершить задачу.",
    task_done: "Долгая задача завершена.",
    task_failed: "Долгая задача завершилась с ошибкой.",
    service_down: "Сервис 24/7 упал и перезапускается.",
    approval: "Требуется подтверждение действия.",
    health: "Проверка здоровья нашла проблему.",
  };
  const body = bodies[status] || "Откройте приложение.";
  event.waitUntil(
    self.registration.showNotification("Уведомление о задаче", {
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
