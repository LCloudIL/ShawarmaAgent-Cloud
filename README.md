<div align="center">

# 🌯 ShawarmaAgent Cloud

### Your own AI agent platform. On your server. Working 24/7.

**Not another chat window. Not a wrapper. A full cloud agent system you own** —
sub-agents with their own models, a real Linux machine in a sandbox,
a million-token context you control, background jobs that never sleep,
and a phone app that is just the remote control while your server does the work.

[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)
![Self-hosted](https://img.shields.io/badge/self--hosted-your%20VPS-brightgreen.svg)
![PWA](https://img.shields.io/badge/PWA-installable-purple.svg)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED.svg)
![gVisor](https://img.shields.io/badge/sandbox-gVisor-orange.svg)
[![Telegram](https://img.shields.io/badge/Telegram-@lcloud__il-26A5E4.svg)](https://t.me/lcloud_il)

**[Quick start](#-quick-start)** · **[Why it's different](#-why-shawarmaagent-cloud-is-different)** ·
**[What you can do](#-what-you-can-do-with-it)** · **[Architecture](#-architecture)** ·
**[Security](#-security-model)** · **[Contact](https://t.me/lcloud_il)**

</div>

---

Most "AI agents" are a chat box with a system prompt. Close the tab — the work
stops. ShawarmaAgent Cloud flips that: **the agent lives on your server**.
Your phone or laptop is just the remote. Jobs queue in PostgreSQL, workers chew
through them around the clock, sub-agents run in parallel with different
models, code executes in an isolated Linux sandbox, and results land in your
pocket as push notifications.

One owner. One VPS. Your domain, your keys, your data. No subscriptions to
us, no telemetry, no lock-in — bring any provider and pay them directly.

> **Status: 2.0.0-rc.5-public, release candidate.** It runs in production for
> its author every day, but treat it like an RC: bring it up on your host,
> verify login, queue and backup restore before trusting it with real data.
> Single-owner by design — this is a personal platform, not a multi-user SaaS.

## ⚡ Why ShawarmaAgent Cloud is different

- **🧠 A team, not a chatbot.** Six built-in sub-agents out of the box —
  designer, architect, debugger, coder, QA auditor, doc digest — each with its
  own model, instructions, description and on/off toggle. Build your own
  specialists and teams in the UI. Every sub-agent carries a **fallback model
  chain**: primary model down or rate-limited? The chain takes over
  automatically, no dead jobs.
- **📏 Context you command: up to 1000K, forced.** Set the context cap
  globally or per chat — and *force* it. The limit applies even when the
  provider catalog claims a smaller window or doesn't know the window at all.
  A live context ring over the composer shows exactly what is loaded, and the
  quick context menu really trims history to the cap you picked. No more
  guessing what the model saw.
- **🐧 A real Linux machine inside your agent.** Python, Shell and Node in a
  **gVisor-sandboxed runner**: `pip install` and `npm install` once — packages
  **persist forever** across restarts. Full terminal in the PWA, long-running
  jobs with no 120-second leash, and **24/7 services** with a watchdog that
  brings them back after a reboot.
- **🌐 Internet on a leash — your leash.** Sandbox networking has four modes,
  global and per chat: **off / packages-only / approval / full**. All traffic
  goes through an authenticated egress proxy; the sandbox has no direct route
  to the internet and private/metadata networks are blocked. Let the agent
  install packages but nothing else — or open the gates when you trust the task.
- **🛂 Permissions with receipts.** Every powerful action passes a policy:
  **auto / approval / deny**, per tool and per chat, with approval cards in
  the app and a journal of every decision. The agent moves fast where you
  allowed it and stops where you didn't.
- **🔑 Bring your own keys, bring any model.** OpenAI and OpenAI-compatible
  APIs, Anthropic, Gemini, Meta Model API, OpenRouter, local Ollama / LM
  Studio and more — configured in the web UI, stored encrypted (AES-256-GCM),
  never sent back to the browser in plain text. Mix a flagship for reasoning
  with a cheap fast model for chores; sub-agent chains make that automatic.
- **👁️ Sign in with your face.** Full **Passkey (WebAuthn / FIDO2)**
  integration: register your iPhone once and unlock the platform with
  **Face ID / Touch ID** — no password typing, nothing phishable, the private
  key never leaves your device. Password + TOTP stay as the rock-solid base
  and recovery path; the passkey is the fast, secure everyday door, with
  optional 30-day remembered devices on hardware you trust.
- **📱 A PWA that behaves like a native app.** Install it on your home screen:
  Web Push, offline send queue with deduplication, Web Share Target (share
  into the agent from any app), and themes — including **Retrowave**, an
  animated synthwave sun and grid that pauses when the tab hides and respects
  reduced-motion.
- **🎯 More than chat.** Missions with plans and verification, scheduled
  automations, long-term memory and skills (`SKILL.md`), files with OCR, a
  live agent browser, MCP servers, voice mode, encrypted backups and data
  export. Three tabs — **Chats · Tools · Settings** — everything one thumb away.

## 🚀 What you can do with it

- **Delegate like a manager.** "Research X, draft Y, review it for holes" —
  the architect plans, the coder writes, QA tries to break it, each on the
  model you assigned, in parallel, while your phone is in your pocket.
- **Run code that stays.** Install your Python stack once, then ask the agent
  to crunch data, generate reports or scrape a site — packages, files and
  state are still there tomorrow.
- **Keep services alive.** A bot, a monitor, a scheduled scraper: register it
  as a 24/7 service and the watchdog restarts it after crashes and reboots.
- **Feed it a million tokens.** Drop a whole codebase or a stack of documents
  into a chat, force the 1000K cap, watch the context ring, and ask questions
  across all of it.
- **Automate your routine.** Morning digests, inbox triage, periodic checks —
  scheduled automations run on the server and push you the result.
- **Control the blast radius.** Packages-only internet for untrusted tasks,
  approval cards for anything sensitive, deny rules where the agent must
  never go. Power with a seatbelt.

## 🔬 Feature deep-dive

### Sub-agents & model chains
Specialists and teams with per-agent provider, model, description and
instructions; enable/disable toggles; **fallback chains** so one provider
outage doesn't kill a job. Settings inherit cleanly: global defaults →
per-chat overrides → an immutable job snapshot taken at enqueue time, so a
running job never changes rules mid-flight. Specialist models are really
applied in inference, with budget and usage accounting per agent.
See [SWARM.md](SWARM.md) and [TEAMS.md](TEAMS.md).

### Forced context, up to 1000K
`context_cap_forced` — 1,000,000 tokens or any custom value from 1K to 10M,
globally and per chat, applied regardless of the catalog window, with a clear
warning when you exceed what a provider claims. Live indicator, presets and
toggles in the quick menu, and trimming that actually trims.

### gVisor runner: persistent packages + internet modes
An isolated Linux (Python/Shell/Node) behind `runsc`, read-only root, no
direct internet, no DNS leaks. `/home/agent` persists: packages, tools and
files survive restarts. Internet modes — **off** (default), **packages-only**,
**approval**, **full** — enforced by an authenticated egress proxy in an
internal network with private and cloud-metadata ranges blocked.
See [LAB.md](LAB.md).

### Terminal, long jobs, 24/7 services
A real PTY terminal in the PWA, background jobs without artificial time
limits, and supervised services with watchdog restarts. Close the app; the
server keeps working and pushes you when it's done.

### Permissions policy
Auto / approval / deny rules per tool and per chat, time-boxed grants,
approval cards, and a full decision journal. See [APPROVALS.md](APPROVALS.md).

### Providers: BYOK, no middleman
OpenAI-compatible, Anthropic, Gemini, Meta Model API, OpenRouter, local
servers and subscription connectors (check provider terms yourself). Keys
live encrypted on your server; the UI masks key-shaped tokens everywhere,
including error messages and chat previews. See [MODELS.md](MODELS.md).

### PWA: push, offline, share
Installable on iOS and Android home screens, Web Push notifications, an
offline queue that sends when you're back, Share Target from other apps,
safe-area-correct layout on modern iPhones, and themes from minimal to full
Retrowave. See [NOTIFICATIONS.md](NOTIFICATIONS.md).

### Missions, automations, memory, MCP, browser
Planned missions with verification steps, cron-like automations, persistent
memory and installable skills, MCP server support, files + OCR, and a live
Chromium the agent can drive under an SSRF-aware policy.
See [MISSIONS-UI.md](MISSIONS-UI.md), [AUTOMATIONS.md](AUTOMATIONS.md),
[BROWSER.md](BROWSER.md), [TOOLS.md](TOOLS.md).

## 🏗 Architecture

```text
Phone / PC ── HTTPS :443 ──▶ Caddy ──▶ static PWA + FastAPI (api)
                                         ├─ PostgreSQL: chats, queue, files, journals
                                         ├─ Redis: job delivery, login sessions
                                         └─ OCR: Tesseract + Poppler, local
Celery Beat ──▶ dispatcher ──▶ worker ──▶ models, tools, notifications
                                          ├─ pilot: Chromium (browser profile)
                                          ├─ runner/sandbox: gVisor runsc (compute)
                                          └─ egress: authenticated sandbox proxy
```

PostgreSQL is the source of truth for background work: jobs survive closed
tabs and worker restarts. Base stack (`compose.yaml`): `db`, `redis`, `api`,
`worker`, `beat`, `caddy`. Optional profiles plug in at init time:
`browser.yaml` (live Chromium), `compute.yaml` (runner/sandbox/egress),
`chatgpt.yaml` / `copilot.yaml` (subscription connectors).

## 🛠 Quick start

You need: a VPS with **Ubuntu 24.04**, Docker Engine + Compose v2, **your own
domain** with an A record pointing at the server (AAAA only with working
IPv6), and TCP/UDP 443 open. The Linux sandbox profile (`--compute`) also
needs **gVisor** registered in Docker as the `runsc` runtime — without it the
profile refuses to start; there is no silent fallback to runc.
Full walkthrough: [INSTALL-UBUNTU.md](INSTALL-UBUNTU.md) ·
[CLOUD-CLI.md](CLOUD-CLI.md).

```sh
# 1. Get the code onto your server
git clone <repository-url> shawarma-agent && cd shawarma-agent
chmod 0750 cloud.sh backup.sh ops/*.sh

# 2. Create .env with YOUR domain (any domain works)
sudo ./cloud.sh init --domain example.com --provider ui
#    --compute adds the gVisor sandbox, --browser the live browser

# 3. Enroll TOTP on a trusted machine (see AUTH.md);
#    secrets/owner_totp must exist on the server before first start

# 4. Validate, launch, verify
sudo ./cloud.sh config
sudo ./cloud.sh up
sudo ./cloud.sh verify
```

Replace `example.com` with your domain: it lands in `.env` as `DOMAIN`, and
Caddy obtains the TLS certificate automatically (ACME TLS-ALPN-01 over TCP
443 — port 80 not required). `init` generates `APP_PASSWORD`, `SECRET_KEY` and
the PostgreSQL password without printing them; save `APP_PASSWORD` from `.env`
into your password manager in a private terminal. Then open
`https://<your-domain>`, log in with password + TOTP, install the PWA, and add
your provider under **Settings → Models & costs**.

## 🔒 Security model

- **One owner, no registration.** Sign-in is layered: password + TOTP as the
  base, plus **Passkeys (WebAuthn / FIDO2)** for Face ID / Touch ID unlock —
  ES256/RS256 credentials verified server-side with signature-counter replay
  protection, manageable and revocable per device in Settings. Remembered
  devices stay signed in for 30 days; sessions are Secure, HttpOnly,
  SameSite=Strict cookies. This is a personal platform, not a public SaaS.
- **Secrets stay home.** `.env` is `0600`; provider keys are encrypted at
  rest (AES-256-GCM) and never returned to the browser in plain text. Never
  commit `.env` or `secrets/`.
- **Sandbox by default.** gVisor isolation, read-only root, no direct
  internet, egress only through the authenticated proxy with private ranges
  blocked; the agent browser is SSRF-guarded. This reduces risk — it does not
  make running untrusted code or visiting hostile sites 100% safe.
- **Your URL is public even if your repo isn't.** Guard the password and
  TOTP, patch the host, keep encrypted backups and test restores:
  [RECOVERY.md](RECOVERY.md) · [SECURITY.md](SECURITY.md) · [AUTH.md](AUTH.md).

## 🗺 Roadmap teaser

The platform keeps growing: richer agent regressions, deeper workspace/Git
integration, and a platform API so other tools can call your agent. Ideas and
contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## 📚 Documentation

[Install on Ubuntu](INSTALL-UBUNTU.md) · [cloud.sh helper](CLOUD-CLI.md) ·
[Login & TOTP](AUTH.md) · [Models & providers](MODELS.md) ·
[Sub-agents](SWARM.md) · [Teams & specialists](TEAMS.md) ·
[Linux lab](LAB.md) · [Browser](BROWSER.md) ·
[Automations](AUTOMATIONS.md) · [Approvals](APPROVALS.md) ·
[Notifications](NOTIFICATIONS.md) · [Backups & recovery](RECOVERY.md) ·
[Deployment](DEPLOY.md) · [Security](SECURITY.md) ·
[Contributing](CONTRIBUTING.md)

## 💬 Contact

Questions, ideas, feedback — or you just want to show off your install:

**Telegram: [@lcloud_il](https://t.me/lcloud_il)**

## 📄 License

[GPL-3.0](LICENSE). Provided "as is", without warranty. Provider API and
subscription costs are paid by the owner of each installation.

<div align="center">

**🌯 ShawarmaAgent Cloud — your agent, your server, working while you sleep.**

</div>
