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
Single-owner by design — this is a personal platform, not a multi-user SaaS.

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
- **🌍 A live browser the agent actually drives.** A real Chromium (the
  *pilot*) runs on your server: the agent opens pages, clicks, scrolls, fills
  public fields, extracts text and screenshots its progress — and you can
  **watch it live and take over at any moment**, steer the page yourself,
  then hand control back to the agent mid-scenario. SSRF-guarded by design:
  operator allowlist, public-address checks, no route into your private
  network. Details below.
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

### Live browser with human takeover
The agent gets a real **Chromium pilot** on your server — not a text scraper.
It opens pages, follows links, clicks, scrolls, switches tabs, fills public
fields by CSS selector, waits for elements, extracts text and captures
screenshots, as one-off runs or as saved, repeatable scenarios you can
schedule like cron jobs. Every run keeps its journal and snapshots, and the
result lands back in the chat.

And you are never locked out of the loop: open **Watch browser** on a running
scenario and hit **Take control** — the agent pauses between steps, the page
is yours to click, scroll and steer, and **Return to agent** resumes the
scenario from the next step in the same tab. Start a scenario paused when you
want to drive the first move yourself.

Safety is structural, not a prompt: Chromium runs unprivileged with **no
network interface of its own**; a broker performs HTTPS GET requests only to
hosts on your operator allowlist (`BROWSER_HOSTS`), verifies DNS resolves to
public addresses and pins it for the request — no SSRF into your LAN, no
cloud-metadata endpoints, no cookies or credentials attached. It is built
for public pages: the pilot never logs into your accounts, so there are no
passwords for it to leak. See [PILOT.md](PILOT.md) and [BROWSER.md](BROWSER.md).

### Missions, automations, memory, MCP
Planned missions with verification steps, cron-like automations, persistent
memory and installable skills, MCP server support, and files + OCR.
See [MISSIONS-UI.md](MISSIONS-UI.md), [AUTOMATIONS.md](AUTOMATIONS.md),
[TOOLS.md](TOOLS.md).

## ✨ Small things, done right

The details you feel every day:

- **📤 Share into the agent** — Web Share Target: send links, text and files
  from any app straight into a chat.
- **📴 Offline queue** — write on the subway; messages send themselves when
  you're back, deduplicated so nothing arrives twice.
- **🔔 Web Push** — job done, approval needed, automation finished: your
  pocket knows before you open the app.
- **🎙 Voice mode** — talk to the agent and hear it back, hands-free.
- **🔎 OCR built in** — photos and PDFs become searchable text locally
  (Tesseract + Poppler), no third-party upload.
- **🎯 Missions with verification** — plans that check their own steps
  instead of declaring victory.
- **🧠 Memory & skills** — long-term memory plus installable `SKILL.md`
  skill packs the agent actually follows.
- **🔌 MCP servers** — plug in Model Context Protocol tools and use them
  from any chat.
- **📦 Export & migrate** — your chats, files and settings export and move
  to another host; no lock-in, ever.
- **🎨 Themes** — from clean minimal to animated **Retrowave** synthwave,
  reduced-motion aware.
- **📏 Context ring** — always know exactly how full the model's context
  is, with one-tap presets and toggles.
- **🧾 Approval journal** — every permission decision recorded: who, what,
  when, and what you allowed.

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
