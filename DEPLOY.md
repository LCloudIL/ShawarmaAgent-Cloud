# ShawarmaAgent Cloud: развёртывание на Ubuntu 24.04 LTS

## Сервер и DNS

Домен — ваш собственный (значение `DOMAIN` в `.env`; в примерах ниже `example.com`). Направьте A-запись на сервер. Добавляйте AAAA только при работающем IPv6. Разрешите входящие TCP 443 и, для HTTP/3, UDP 443 на сервере и в облачном межсетевом экране. Сохраните доступ по SSH для администратора. Нужен исходящий доступ к DNS, реестрам образов, пакетным репозиториям, центру сертификации и API выбранной модели.

Caddy получает сертификат автоматически через TLS-ALPN-01. TCP 443 должен вести прямо на Caddy без завершения TLS на промежуточном прокси. Порт 80 закрыт: вводите **https://** явно, редиректа с HTTP нет. Только Caddy публикует порты во внешнюю сеть. Опциональный `chatgpt.yaml` публикует порт возврата только на 127.0.0.1. Внутри сети Compose трафик не шифруется. Не подключайте посторонние контейнеры к этой сети: Uvicorn доверяет заголовкам прокси, Redis доступен без пароля.

## Установка

На чистой Ubuntu установите Docker Engine и плагин Compose v2 из [официального репозитория Docker](https://docs.docker.com/engine/install/ubuntu/#install-using-the-apt-repository). Если Docker уже установлен, достаточно проверить версию Compose.

```bash
sudo apt update
sudo apt install -y ca-certificates curl openssl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker compose version
```

Скопируйте проект целиком, включая скрытые файлы, в `/opt/shawarma-agent`. Далее команды выполняются администратором из этого каталога. Для первой установки:

```bash
sudo -i
cd /opt/shawarma-agent
for f in backend/main.py backend/requirements.txt frontend/package.json frontend/package-lock.json; do
  test -f "$f" || { echo "Нет файла $f"; exit 1; }
done
umask 077
test -f .env || cp .env.example .env
chmod 600 .env
nano .env
```

## Настройки `.env`

- `DOMAIN` — одно имя вашего домена, например `agent.example.com`, без схемы, порта и пути. В `.env.example` стоит заглушка `example.com` — замените её своим доменом.
- `POSTGRES_PASSWORD` — результат `openssl rand -hex 32`. Используйте только hex: Compose подставляет пароль в `postgresql+psycopg://…@db:5432/lavash` без URL-кодирования. При существующем томе изменение `.env` не меняет пароль роли PostgreSQL.
- `APP_PASSWORD` — уникальный пароль для входа, от 16 символов. `SECRET_KEY` — отдельное случайное значение от 32 символов. Для каждого выполните `openssl rand -hex 32` отдельно. Не используйте одно значение дважды.
- `AI_PROVIDER` в режиме API — `openai`, `anthropic` или `gemini`. Задайте `AI_API_KEY` и доступную по этому ключу `AI_MODEL`. Для буквального значения с `$` или `#` используйте одинарные кавычки.
- Если вместо ключа используется подписка, прочитайте [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md): `chatgpt` или `copilot` + `AI_MODEL=auto`, подключите соответствующий Compose-файл. Для первичного подключения ChatGPT нужен приватный loopback, не открывайте 1455 в интернет.
- `AI_BASE_URL` — оставьте пустым для стандартного адреса. Для собственного сервиса укажите доверенный HTTPS-корень с версией, например `https://api.openai.com/v1`, без `/chat/completions`. На этот адрес отправляются ключ и данные запросов.

`DATABASE_URL` и `REDIS_URL` определены в Compose. Не публикуйте `.env`, полную конфигурацию `docker compose config` или дампы. Сохраните отдельную защищённую копию настроек.

## До первого запуска

Настройте обязательный второй фактор по [AUTH.md](AUTH.md). Интерактивный скрипт нужно запускать владельцу на доверенном компьютере, не в API и не в чате. До запуска API проверьте наличие файла `secrets/owner_totp`, доступного контейнеру API. В архив дистрибутива он не входит.

## Первый запуск и проверка

```bash
docker compose config -q
docker compose up -d --build --wait --wait-timeout 240
docker compose ps
docker compose logs --tail=60 caddy api worker beat
curl -fsS https://<ваш-домен>/api/health
```

Проверьте домен в `curl`. Выдача сертификата может занять несколько минут. Ожидается успешный ответ API, не HTML. Откройте сайт, проверьте вход и выполнение фоновой задачи. Если API не стартует, проверьте переменные и `docker compose logs --tail=80 api db redis`. Если сертификат не выдан, проверьте A/AAAA, доступность TCP 443 и журнал Caddy.

Фронтенд собирается через `npm ci` по `frontend/package-lock.json`; результат `dist` входит в образ Caddy. API должен отдавать `/api/health` без авторизации. Worker и beat стартуют после готовности API. Запускайте только один beat: его локальное состояние в `/tmp` сбрасывается при пересоздании. PostgreSQL, Redis и данные Caddy хранятся в именованных томах. Не используйте `docker compose down -v` для обновления.

## Дополнения, перенос и резервирование

Базовый стек запускается без браузерного движка и без исполнителя кода. Для тестового стенда с Chromium добавляйте `-f browser.yaml`; для отдельно подготовленного стенда с gVisor `-f compute.yaml`. Если включены оба, команды из корня такие:

```sh
docker compose -f compose.yaml -f browser.yaml -f compute.yaml config -q
docker compose -f compose.yaml -f browser.yaml -f compute.yaml up -d --build --wait --wait-timeout 300
```

Применяйте одинаковый список файлов и имя проекта при обновлениях, иначе настройки изменятся. Реальные контейнеры Chromium и gVisor требуют приёмки на отдельном стенде. Не запускайте на рабочем сервере до проверки. Все необходимые переменные перечислены в `.env.example`; дополнительные ключи и списки подключения по умолчанию пустые. Не включайте дополнительные профили, пока не прочитаны [PILOT.md](PILOT.md), [LAB.md](LAB.md) и [TOOLS.md](TOOLS.md). Подключение дополнительных моделей — [MODELS.md](MODELS.md), уведомления — [NOTIFICATIONS.md](NOTIFICATIONS.md).

Сначала проверьте резервирование и восстановление в пустую тестовую БД по [RECOVERY.md](RECOVERY.md). Старую команду создания открытых дампов более не используйте. Вручную перенести чаты и библиотеку из мобильного приложения — [MIGRATE.md](MIGRATE.md); между установками PWA — [PORTABLE.md](PORTABLE.md). Перед обновлением сохраните версию исходников, выполните зашифрованный бэкап, отдельно защитите конфигурацию и TOTP. После остановки старого планировщика и окончания активных задач используйте согласованную версию всех сервисов, не перезаписывайте `.env` и `secrets/`. При старте API добавляет новые таблицы автоматически. Не запускайте одновременно две копии планировщика на одних данных и не восстанавливайте Redis в новый экземпляр.

### Изменения 0.5

Сделайте резервную копию, остановите планирование и дождитесь завершения текущих операций перед обновлением на стенде. Пересоберите образ приложения (Tesseract, три языка и Poppler), worker, Beat и интерфейс, при включенном compute также runner. Схему дополняет API до старта worker. Никакие папки не наблюдаются по умолчанию. Проверьте [панель](MONITOR.md) и [инструкции проверки Linux](LAB.md). Не заменяйте gVisor обычным процессом на хосте.
