# ShawarmaAgent Cloud: deploying on Ubuntu 24.04 LTS

## Server and DNS

The domain is your own (the `DOMAIN` value in `.env`; `example.com` in the examples below). Point an A record at the server. Add AAAA only if IPv6 works. Allow inbound TCP 443 and, for HTTP/3, UDP 443 on the server and in the cloud firewall. Keep SSH access for the administrator. Outbound access to DNS, image registries, package repositories, the certificate authority, and the chosen model's API is required.

Caddy obtains a certificate automatically via TLS-ALPN-01. TCP 443 must lead directly to Caddy, with no TLS termination on an intermediate proxy. Port 80 is closed: type **https://** explicitly; there is no redirect from HTTP. Only Caddy publishes ports to the external network. The optional `chatgpt.yaml` publishes the return port only on 127.0.0.1. Traffic inside the Compose network is not encrypted. Do not connect third-party containers to this network: Uvicorn trusts proxy headers, and Redis is accessible without a password.

## Installation

On a clean Ubuntu, install Docker Engine and the Compose v2 plugin from the [official Docker repository](https://docs.docker.com/engine/install/ubuntu/#install-using-the-apt-repository). If Docker is already installed, it is enough to check the Compose version.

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

Copy the whole project, including hidden files, to `/opt/shawarma-agent`. From then on, commands are run by the administrator from that directory. For the first installation:

```bash
sudo -i
cd /opt/shawarma-agent
for f in backend/main.py backend/requirements.txt frontend/package.json frontend/package-lock.json; do
  test -f "$f" || { echo "Missing file $f"; exit 1; }
done
umask 077
test -f .env || cp .env.example .env
chmod 600 .env
nano .env
```

## `.env` settings

- `DOMAIN` — a single name of your domain, for example `agent.example.com`, with no scheme, port, or path. `.env.example` contains the placeholder `example.com` — replace it with your domain.
- `POSTGRES_PASSWORD` — the output of `openssl rand -hex 32`. Use hex only: Compose substitutes the password into `postgresql+psycopg://…@db:5432/lavash` without URL encoding. With an existing volume, changing `.env` does not change the PostgreSQL role password.
- `APP_PASSWORD` — a unique sign-in password, at least 16 characters. `SECRET_KEY` — a separate random value of at least 32 characters. Run `openssl rand -hex 32` separately for each. Do not use one value twice.
- `AI_PROVIDER` in API mode is `openai`, `anthropic`, or `gemini`. Set `AI_API_KEY` and an `AI_MODEL` available with that key. For a literal value containing `$` or `#`, use single quotes.
- If a subscription is used instead of a key, read [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md): `chatgpt` or `copilot` + `AI_MODEL=auto`, and include the corresponding Compose file. The initial ChatGPT connection needs a private loopback; do not expose 1455 to the internet.
- `AI_BASE_URL` — leave empty for the standard address. For your own service, specify a trusted HTTPS root with the version, for example `https://api.openai.com/v1`, without `/chat/completions`. The key and request data are sent to this address.

`DATABASE_URL` and `REDIS_URL` are defined in Compose. Do not publish `.env`, the full `docker compose config` output, or dumps. Keep a separate protected copy of the settings.

## Before the first launch

Set up the mandatory second factor following [AUTH.md](AUTH.md). The owner must run the interactive script on a trusted computer, not in the API and not in chat. Before starting the API, check that the `secrets/owner_totp` file exists and is accessible to the API container. It is not included in the distribution archive.

## First launch and verification

```bash
docker compose config -q
docker compose up -d --build --wait --wait-timeout 240
docker compose ps
docker compose logs --tail=60 caddy api worker beat
curl -fsS https://<your-domain>/api/health
```

Check the domain in `curl`. Certificate issuance may take a few minutes. A successful API response is expected, not HTML. Open the site and check sign-in and background task execution. If the API does not start, check the variables and `docker compose logs --tail=80 api db redis`. If the certificate is not issued, check A/AAAA, TCP 443 reachability, and the Caddy log.

The frontend is built with `npm ci` from `frontend/package-lock.json`; the `dist` result is included in the Caddy image. The API must serve `/api/health` without authorization. Worker and beat start after the API is ready. Run only one beat: its local state in `/tmp` is reset when it is recreated. PostgreSQL, Redis, and Caddy data are stored in named volumes. Do not use `docker compose down -v` for updates.

## Add-ons, migration, and backups

The base stack runs without a browser engine and without a code executor. For a test stand with Chromium, add `-f browser.yaml`; for a separately prepared stand with gVisor, `-f compute.yaml`. If both are enabled, the commands from the root are:

```sh
docker compose -f compose.yaml -f browser.yaml -f compute.yaml config -q
docker compose -f compose.yaml -f browser.yaml -f compute.yaml up -d --build --wait --wait-timeout 300
```

Use the same list of files and project name for updates, otherwise the settings will change. Real Chromium and gVisor containers require acceptance testing on a separate stand. Do not run them on the production server before testing. All required variables are listed in `.env.example`; additional keys and connection lists are empty by default. Do not enable additional profiles until you have read [PILOT.md](PILOT.md), [LAB.md](LAB.md), and [TOOLS.md](TOOLS.md). Connecting additional models is covered in [MODELS.md](MODELS.md), notifications in [NOTIFICATIONS.md](NOTIFICATIONS.md).

First verify backup and restore into an empty test database following [RECOVERY.md](RECOVERY.md). Do not use the old command for creating open dumps anymore. To manually migrate chats and the library from the mobile app, see [MIGRATE.md](MIGRATE.md); between PWA installations, [PORTABLE.md](PORTABLE.md). Before updating, save the source version, make an encrypted backup, and separately protect the configuration and TOTP. After stopping the old scheduler and letting active tasks finish, use a consistent version of all services and do not overwrite `.env` or `secrets/`. On startup, the API adds new tables automatically. Do not run two copies of the scheduler on the same data at once, and do not restore Redis into a new instance.

### Changes in 0.5

Make a backup, stop scheduling, and wait for current operations to finish before updating on the stand. Rebuild the application image (Tesseract, three languages, and Poppler), worker, Beat, and the UI, and, if compute is enabled, the runner as well. The API extends the schema before the worker starts. No folders are watched by default. Check the [dashboard](MONITOR.md) and the [Linux verification instructions](LAB.md). Do not replace gVisor with an ordinary host process.
