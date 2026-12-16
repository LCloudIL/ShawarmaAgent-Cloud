# Installing ShawarmaAgent Cloud on Ubuntu Server 24.04

A generic guide for installing on **your own domain** (examples use
`example.com`; substitute yours). One owner, one VPS, Docker Compose.
Order: host and DNS → Docker → (optionally) gVisor → code → `cloud.sh init`
→ TOTP → `up` → `verify` → backup. Helper details —
[CLOUD-CLI.md](CLOUD-CLI.md); sign-in and the second factor — [AUTH.md](AUTH.md).

Do not paste passwords, tokens, QR codes, `.env` or raw
logs into chats and tickets. Do not print the full `docker compose config` / `docker inspect` — they contain
secrets.

## 1. Host, domain and network

- A full 64-bit VM with systemd (preferably amd64). A guideline, not a
  guaranteed minimum: 2 vCPU / 4 GB RAM / 40 GB SSD for the base stack;
  with Chromium, OCR and the sandbox — 4 vCPU / 8 GB and more. Allow room for
  images, data and backups.
- Ubuntu 24.04 LTS, time synchronization enabled (important for TOTP and TLS),
  standard security updates installed.
- DNS: an A record for your domain pointing to the server IP; AAAA only with working IPv6 all the way to
  the server itself. Direct TLS to Caddy is required: no CDN or third-party HTTPS proxy
  in front of it.
- Inbound **TCP 443** and **UDP 443** (HTTP/3) open. Port 80 is not needed: Caddy
  obtains the certificate via ACME TLS-ALPN-01 over 443. Do not expose PostgreSQL, Redis, the API or
  Docker to the outside. Remember that Docker can bypass UFW filters
  for published ports.
- Outbound access: DNS, APT, image registries, npm/PyPI (build), ACME and the APIs of
  your chosen AI providers.
- Administrative SSH-key access and the provider's rescue console
  verified **before** changing firewall rules.

## 2. Docker Engine and Compose

Only if Docker is not installed yet (if it is, check
`docker compose version` and `--wait` support).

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
dig +short A example.com   # your domain: must return this server's IP
```

The Compose v2 plugin (`docker compose`) is required, not the old Python `docker-compose`.
Docker access is equivalent to root — do not add extra users to the
`docker`.

## 3. gVisor (only for the Linux sandbox profile `--compute`)

The sandbox runs **only** under the gVisor runtime `runsc`; there is no fallback to runc,
and `cloud.sh` will refuse to start the compute profile without a registered
`runsc`. Install gVisor following the official guide
(<https://gvisor.dev/docs/user_guide/install/>) and register the runtime in
Docker, then verify:

```bash
sudo docker info --format '{{json .Runtimes}}'   # must contain "runsc"
```

If you do not need the sandbox, skip this step and do not use `--compute`.

## 4. Code and initialization

```bash
sudo mkdir -p /opt/shawarma-agent
# unpack the release archive or clone the repository into this directory, then:
cd /opt/shawarma-agent
sudo chmod 0750 cloud.sh backup.sh ops/*.sh
sudo ./cloud.sh init --domain example.com --provider ui
```

- `--domain` — your domain as a bare hostname, without scheme, port or path. With no
  arguments, `init` asks for the domain and provider in an interactive terminal.
- `--provider ui` — the recommended start: provider keys are added later in the
  web interface, and `.env` holds no AI keys. Alternatives: `openai`, `anthropic`,
  `gemini`, `muse` (Meta Model API), `chatgpt`, `copilot` — see
  [CLOUD-CLI.md](CLOUD-CLI.md).
- Profiles: `--compute` (gVisor sandbox), `--browser` (live Chromium),
  `--chatgpt`, `--copilot`. Enable only what you are ready to verify.
- `init` creates `.env` (0600) with the domain, profiles and three generated
  secrets (`APP_PASSWORD`, `SECRET_KEY`, the PostgreSQL password) and does not overwrite an
  existing file. Save `APP_PASSWORD` from `.env` into a password manager,
  opening the file only in a private terminal. Make an encrypted copy of
  `.env` off the server.

The install directory name is your choice, but do not rename it after the
first launch: the Compose project name (and its volumes) is derived from the directory.

## 5. Second factor (TOTP) before the first launch

Follow [AUTH.md](AUTH.md): on a trusted personal computer, run
`python backend/enroll.py`, scan the QR into an authenticator app and
deliver the `owner_totp` file to the server over a secure channel:

```bash
sudo install -d -m 0700 secrets
# copy owner_totp into secrets/ securely (scp), then:
sudo chown 10001:10001 secrets/owner_totp
sudo chmod 0400 secrets/owner_totp
```

Without a valid `secrets/owner_totp` the API will not start, and `cloud.sh up` will honestly
refuse to continue.

## 6. Launch and verification

```bash
sudo ./cloud.sh config    # validate .env and Compose without printing secrets
sudo ./cloud.sh up        # build and start, wait for readiness
sudo ./cloud.sh ps        # service status
sudo ./cloud.sh verify    # containers + https://<your-domain>/api/health
curl -fsS https://example.com/api/health   # your domain
```

The first certificate issuance may take a minute — repeat `verify` later.
Then from your phone: open `https://<your-domain>`, sign in with `APP_PASSWORD` and the
TOTP code, add the PWA to the home screen (on iOS, Safari and PWA sign-ins are
separate storages; sign in from the installed PWA), add a provider in
"Settings → Models and spending" and check one harmless request and a background
job.

## 7. Backups and updates

- Set up encrypted backups and **verify restore** before
  moving production data: [RECOVERY.md](RECOVERY.md). The
  `ops/install-timer.sh` timer is installed only after a successful manual restore
  cycle and requires a public age key in `/etc/lavash/backup.recipient`.
- Update: backup → new code in a separate directory/revision →
  `sudo ./cloud.sh up` (rebuild) → `verify`. Do not delete volumes or clear
  Redis: it holds the queue and sessions.
- Stop without data loss: `sudo ./cloud.sh stop`.

## 8. If something did not come up

- `verify` fails on HTTPS — check DNS (A/AAAA), TCP 443 to the server and that
  no third-party TLS proxy sits in front of Caddy; wait for certificate issuance.
- `up` refuses because of TOTP — check `secrets/` (0700) and
  `secrets/owner_totp` (10001:10001, 0400) per [AUTH.md](AUTH.md).
- The compute profile does not start — `runsc` is not registered in Docker (step 3);
  this is a deliberate refusal, not a bug.
- Diagnostics without leaking secrets: `sudo ./cloud.sh ps`, logs of individual
  services (`docker compose logs api`, etc.) — do not publish them in full.
