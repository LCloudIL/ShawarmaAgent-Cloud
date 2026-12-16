# Установка ShawarmaAgent Cloud на Ubuntu Server 24.04

Generic-инструкция для установки на **ваш собственный домен** (в примерах —
`example.com`, подставьте свой). Один владелец, один VPS, Docker Compose.
Порядок: хост и DNS → Docker → (опционально) gVisor → код → `cloud.sh init`
→ TOTP → `up` → `verify` → резервная копия. Подробности помощника —
[CLOUD-CLI.md](CLOUD-CLI.md), вход и второй фактор — [AUTH.md](AUTH.md).

Не вставляйте в чаты и тикеты пароли, токены, QR-коды, `.env` и необработанные
журналы. Не печатайте полный `docker compose config` / `docker inspect` — там
секреты.

## 1. Хост, домен и сеть

- Полноценная 64-битная VM с systemd (предпочтительно amd64). Ориентир, не
  гарантированный минимум: 2 vCPU / 4 ГБ RAM / 40 ГБ SSD для базового стека;
  с Chromium, OCR и песочницей — 4 vCPU / 8 ГБ и больше. Заложите место под
  образы, данные и резервные копии.
- Ubuntu 24.04 LTS, синхронизация времени включена (важно для TOTP и TLS),
  штатные обновления безопасности установлены.
- DNS: A-запись вашего домена на IP сервера; AAAA — только при рабочем IPv6 до
  самого сервера. Нужен прямой TLS до Caddy: без CDN или чужого HTTPS-прокси
  перед ним.
- Открыты входящие **TCP 443** и **UDP 443** (HTTP/3). Порт 80 не нужен: Caddy
  получает сертификат по ACME TLS-ALPN-01 через 443. PostgreSQL, Redis, API и
  Docker наружу не открывайте. Помните, что Docker может обходить фильтры UFW
  для опубликованных портов.
- Исходящий доступ: DNS, APT, реестры образов, npm/PyPI (сборка), ACME и API
  выбранных AI-провайдеров.
- Административный доступ по SSH-ключу и резервная консоль провайдера
  проверены **до** изменения правил фаервола.

## 2. Docker Engine и Compose

Только если Docker ещё не установлен (если установлен — проверьте
`docker compose version` и поддержку `--wait`).

```bash
sudo apt update
sudo apt install ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod 0644 /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: noble
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker version
sudo docker compose version
sudo docker run --rm hello-world
dig +short A example.com   # ваш домен: должен вернуть IP этого сервера
```

Нужен плагин Compose v2 (`docker compose`), не старый Python `docker-compose`.
Доступ к Docker равносилен root — не добавляйте лишних пользователей в группу
`docker`.

## 3. gVisor (только для профиля Linux-песочницы `--compute`)

Песочница запускается **только** под gVisor runtime `runsc`; отката на runc
нет, и `cloud.sh` откажется стартовать профиль compute без зарегистрированного
`runsc`. Установите gVisor по официальной инструкции
(<https://gvisor.dev/docs/user_guide/install/>) и зарегистрируйте runtime в
Docker, затем проверьте:

```bash
sudo docker info --format '{{json .Runtimes}}'   # должен содержать "runsc"
```

Если песочница не нужна, пропустите этот шаг и не используйте `--compute`.

## 4. Код и инициализация

```bash
sudo mkdir -p /opt/shawarma-agent
# распакуйте релизный архив или клонируйте репозиторий в этот каталог, затем:
cd /opt/shawarma-agent
sudo chmod 0750 cloud.sh backup.sh ops/*.sh
sudo ./cloud.sh init --domain example.com --provider ui
```

- `--domain` — ваш домен голым именем хоста, без схемы, порта и пути. Без
  аргументов `init` спросит домен и провайдера в интерактивном терминале.
- `--provider ui` — рекомендуемый старт: ключи провайдеров добавляются потом в
  веб-интерфейсе, в `.env` AI-ключей нет. Альтернативы: `openai`, `anthropic`,
  `gemini`, `muse` (Meta Model API), `chatgpt`, `copilot` — см.
  [CLOUD-CLI.md](CLOUD-CLI.md).
- Профили: `--compute` (gVisor-песочница), `--browser` (живой Chromium),
  `--chatgpt`, `--copilot`. Включайте только то, что готовы проверить.
- `init` создаёт `.env` (0600) с доменом, профилями и тремя сгенерированными
  секретами (`APP_PASSWORD`, `SECRET_KEY`, пароль PostgreSQL) и не затирает
  существующий файл. Сохраните `APP_PASSWORD` из `.env` в менеджер паролей,
  открыв файл только в приватном терминале. Сделайте зашифрованную копию
  `.env` вне сервера.

Имя каталога установки — на ваш выбор, но не переименовывайте его после
первого запуска: имя проекта Compose (и его тома) определяется каталогом.

## 5. Второй фактор (TOTP) до первого запуска

Выполните [AUTH.md](AUTH.md): на доверенном личном компьютере запустите
`python backend/enroll.py`, отсканируйте QR в приложение-аутентификатор и
доставьте файл `owner_totp` на сервер защищённым каналом:

```bash
sudo install -d -m 0700 secrets
# скопируйте owner_totp в secrets/ защищённым способом (scp), затем:
sudo chown 10001:10001 secrets/owner_totp
sudo chmod 0400 secrets/owner_totp
```

Без корректного `secrets/owner_totp` API не стартует, и `cloud.sh up` честно
откажется продолжать.

## 6. Запуск и проверка

```bash
sudo ./cloud.sh config    # валидация .env и Compose без вывода секретов
sudo ./cloud.sh up        # сборка и запуск, ожидание готовности
sudo ./cloud.sh ps        # состояние сервисов
sudo ./cloud.sh verify    # контейнеры + https://<ваш-домен>/api/health
curl -fsS https://example.com/api/health   # ваш домен
```

Первый выпуск сертификата может занять минуту — повторите `verify` позже.
Затем с телефона: откройте `https://<ваш-домен>`, войдите с `APP_PASSWORD` и
TOTP-кодом, добавьте PWA на домашний экран (на iOS вход в Safari и в PWA —
разные хранилища, входите из установленной PWA), добавьте провайдера в
«Настройки → Модели и расходы» и проверьте один безобидный запрос и фоновое
задание.

## 7. Резервные копии и обновления

- Настройте зашифрованные резервные копии и **проверьте восстановление** до
  переноса рабочих данных: [RECOVERY.md](RECOVERY.md). Таймер
  `ops/install-timer.sh` ставится только после успешного ручного цикла
  восстановления и требует публичный age-ключ в `/etc/lavash/backup.recipient`.
- Обновление: резервная копия → новый код в отдельный каталог/ревизию →
  `sudo ./cloud.sh up` (пересборка) → `verify`. Не удаляйте тома и не очищайте
  Redis: в нём очередь и сеансы.
- Остановка без потери данных: `sudo ./cloud.sh stop`.

## 8. Если что-то не завелось

- `verify` падает на HTTPS — проверьте DNS (A/AAAA), TCP 443 до сервера и что
  перед Caddy нет чужого TLS-прокси; подождите выпуск сертификата.
- `up` отказывается из-за TOTP — проверьте `secrets/` (0700) и
  `secrets/owner_totp` (10001:10001, 0400) по [AUTH.md](AUTH.md).
- Профиль compute не стартует — `runsc` не зарегистрирован в Docker (шаг 3);
  это намеренный отказ, а не баг.
- Диагностика без утечки секретов: `sudo ./cloud.sh ps`, журналы отдельных
  сервисов (`docker compose logs api` и т.п.) — не публикуйте их целиком.
