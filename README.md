# ShawarmaAgent Cloud · 2.0.0-rc.5-public

> **English summary.** ShawarmaAgent Cloud is a self-hosted, single-owner AI agent
> server with an installable Russian-language PWA. You run it on your own Ubuntu
> 24.04 VPS with Docker Compose and your own domain; your phone is just a remote
> control while the server keeps state and works through the queue 24/7. Bring
> your own provider keys (OpenAI-compatible, Anthropic, Gemini, Meta Model API,
> OpenRouter and more, configured in the web UI). Highlights: sub-agents with
> per-agent models and fallback model chains, a forced context cap up to 1000K
> tokens (global and per chat, with a live context indicator), a gVisor-sandboxed
> Linux runner with persistent packages and per-chat internet modes
> (off / packages-only / approval / full) behind an authenticated egress proxy,
> terminal and long-running background tasks, a permissions policy with approval
> cards, Web Push, offline queue and Web Share Target, and a Retrowave theme.
> It is **not** a multi-user SaaS: one owner, one install, password + TOTP login.
> Licensed under GPL-3.0. Status: release candidate — verify on your own host
> before trusting it with real data. Quick start: see
> [INSTALL-UBUNTU.md](INSTALL-UBUNTU.md).

Персональный серверный AI-агент с устанавливаемой русскоязычной PWA. Телефон —
пульт управления: сервер хранит состояние и обрабатывает очередь, даже когда
окно закрыто. Один владелец, одна установка на вашем домене; это не
многопользовательский SaaS. Целевой хост — Ubuntu Server 24.04, Docker Compose,
ваш домен. Лицензия [GPL-3.0](LICENSE).

**Статус — кандидат в релиз (2.0.0-rc.5-public).** Автотесты и локальная сборка
не заменяют проверку Docker, gVisor, TLS, вашего телефона и реальных
провайдеров на вашем хосте. Сначала поднимите стек, проверьте вход, очередь и
восстановление из резервной копии — и только потом переносите рабочие данные.

## Чем это отличается

- **Суб-агенты и цепочки моделей.** Специалисты и команды со своими моделями,
  описаниями и инструкциями; у каждого суб-агента — цепочка запасных моделей
  (fallback) и переключатель включения. Шесть встроенных суб-агентов из коробки,
  свои добавляются в интерфейсе. Настройки наследуются: глобальные значения по
  умолчанию → переопределения чата → снапшот задания.
- **Forced-контекст до 1000K.** Лимит контекста можно задать вручную — глобально
  и для отдельного чата — и «принудительно» (forced): он действует, даже если
  каталог модели заявляет меньшее окно или окно неизвестно. Индикатор контекста
  в реальном времени показывает расход, а быстрое меню контекста реально
  обрезает историю под выбранный лимит.
- **Runner на gVisor.** Изолированный Linux (Python/Shell/Node) прямо из чата:
  персистентные пакеты (pip/npm переживают перезапуски), терминал, долгие и
  круглосуточные (24/7) задачи. Интернет песочницы управляется режимами
  **выкл / только пакеты / по подтверждению / полный** — глобально и для каждого
  чата; трафик идёт только через аутентифицированный egress-прокси, прямого
  выхода в сеть у песочницы нет.
- **Политика разрешений.** Действия агента проходят через правила
  auto / approval / deny с карточками подтверждения в интерфейсе; журнал
  решений сохраняется.
- **Свои ключи провайдеров.** OpenAI и OpenAI-совместимые API, Anthropic,
  Gemini, Meta Model API (Muse), OpenRouter и другие шаблоны, локальные серверы
  (Ollama, LM Studio). Ключи и модели настраиваются в веб-интерфейсе и хранятся
  зашифрованными (AES-256-GCM); в `.env` ключи не обязательны
  (`AI_PROVIDER=ui`).
- **PWA как родное приложение.** Web Push, офлайн-очередь отправки, Share Target
  (поделиться в приложение из других приложений), установка на домашний экран,
  темы включая **Retrowave**, вход по паролю + TOTP, Passkeys (Face ID / Touch ID).
- **Вокруг чата:** миссии с планом и проверкой, автоматизации по расписанию,
  память и навыки (SKILL.md), файлы и OCR, живой браузер агента, MCP-серверы,
  голосовой режим, резервные копии и перенос данных. Навигация — три вкладки:
  **Чаты · Инструменты · Настройки**.

## Быстрый старт

Нужны: VPS с Ubuntu 24.04, Docker Engine + плагин Compose v2, домен с
A-записью на сервер (AAAA — только при рабочем IPv6), открытые TCP/UDP 443.
Для профиля Linux-песочницы (`--compute`) дополнительно нужен gVisor,
зарегистрированный в Docker как runtime `runsc`; без него профиль не стартует
(никакого тихого отката на runc). Подробно и по шагам —
[INSTALL-UBUNTU.md](INSTALL-UBUNTU.md) и [CLOUD-CLI.md](CLOUD-CLI.md).

```sh
# 1. Получите код на сервер и перейдите в каталог проекта
git clone <адрес-репозитория> shawarma-agent && cd shawarma-agent
chmod 0750 cloud.sh backup.sh ops/*.sh

# 2. Создайте .env: свой домен + провайдер (ui = ключи потом в интерфейсе)
sudo ./cloud.sh init --domain example.com --provider ui
#    --compute добавляет gVisor-песочницу, --browser — живой браузер

# 3. Привяжите второй фактор (TOTP) на доверенном компьютере — см. AUTH.md,
#    файл secrets/owner_totp должен лежать на сервере до первого запуска

# 4. Проверка конфигурации, запуск и проверка здоровья
sudo ./cloud.sh config
sudo ./cloud.sh up
sudo ./cloud.sh verify
```

Замените `example.com` своим доменом: он попадёт в `.env` как `DOMAIN`, Caddy
сам выпустит сертификат (ACME TLS-ALPN-01 через TCP 443, порт 80 не нужен).
`init` генерирует `APP_PASSWORD`, `SECRET_KEY` и пароль PostgreSQL и не
показывает их — сохраните `APP_PASSWORD` из `.env` в менеджер паролей в
приватном терминале. Затем откройте `https://<ваш-домен>`, войдите с паролем и
TOTP-кодом, установите PWA на домашний экран и добавьте провайдера в
«Настройки → Модели и расходы».

## Архитектура

```text
Телефон / ПК → HTTPS :443 → Caddy → статическая PWA и FastAPI (api)
                                      ├─ PostgreSQL: чаты, очередь, файлы, журналы
                                      ├─ Redis: доставка задач и сеансы входа
                                      └─ OCR: Tesseract + Poppler, локальные процессы
Celery Beat → диспетчер → worker → модели, инструменты, уведомления
                                   ├─ pilot: Chromium (профиль browser)
                                   ├─ runner/sandbox: gVisor runsc (профиль compute)
                                   └─ egress: аутентифицированный прокси песочницы
```

База данных — источник истины для фоновой работы: задания переживают закрытие
вкладки и перезапуск worker. Базовый стек (`compose.yaml`): `db`, `redis`,
`api`, `worker`, `beat`, `caddy`. Опциональные профили подключаются отдельными
файлами при `init`: `browser.yaml` (Chromium), `compute.yaml`
(runner/sandbox/egress), `chatgpt.yaml` и `copilot.yaml` (подписочные
подключения — проверяйте право использования и условия провайдеров сами).

## Безопасность

- **Один владелец.** Нет регистрации и многопользовательского режима: вход —
  пароль + TOTP, опционально Passkeys; «запомнить устройство» — 30 суток.
- Секреты живут в `.env` (0600) и зашифрованном хранилище провайдеров; ключи не
  возвращаются в браузер открытым текстом. Не коммитьте `.env` и `secrets/`.
- Песочница работает под gVisor с read-only root и без прямого интернета;
  браузер агента защищён от SSRF к приватным сетям (политика
  `BROWSER_POLICY`). Это снижает риск, но не делает выполнение чужого кода или
  посещение недоверенных сайтов безопасными на 100%.
- Публичный адрес сайта не становится приватным от того, что репозиторий
  приватный: держите пароль и TOTP в тайне, обновляйте хост, делайте
  зашифрованные резервные копии и проверяйте восстановление
  ([RECOVERY.md](RECOVERY.md), [SECURITY.md](SECURITY.md)).

## Документация

[Установка на Ubuntu](INSTALL-UBUNTU.md) · [Помощник cloud.sh](CLOUD-CLI.md) ·
[Вход и TOTP](AUTH.md) · [Модели и провайдеры](MODELS.md) ·
[Суб-агенты](SWARM.md) · [Команды и специалисты](TEAMS.md) ·
[Linux-лаборатория](LAB.md) · [Браузер](BROWSER.md) ·
[Автоматизации](AUTOMATIONS.md) · [Резервные копии](RECOVERY.md) ·
[Развёртывание](DEPLOY.md) · [Безопасность](SECURITY.md) ·
[Участие в разработке](CONTRIBUTING.md)

## Лицензия

[GPL-3.0](LICENSE). Программа поставляется «как есть», без гарантий; расходы
на API провайдеров и подписки оплачивает владелец установки.
