# `cloud.sh` · installing ShawarmaAgent Cloud on your own domain

A local wrapper for installing on **your own domain** (the `DOMAIN` value in `.env`; the examples use `example.com`). This is not a remote deploy: it does not change DNS, the OS, or accounts. `init` works without Docker and asks for the domain (or accepts `--domain HOST`). `up` actually builds and starts the services, including Caddy with external HTTPS on your domain.

**Requirements:** Ubuntu 24.04, `/usr/bin/python3` (standard library only for the CLI), a current Docker Engine with the Compose v2 plugin (`--wait`, JSON in `config` and `ps`), and local rootful Docker without remapping. The administrator is root in a trusted directory that others cannot write to, with trusted `PATH` and `HOME`. Run commands from the root of the same copy: as in `ops/dr.sh`, the Compose project name is derived from the directory. Renaming it may attach different volumes. Host preparation, DNS, TCP 443 directly to Caddy, and backups are covered in [DEPLOY.md](DEPLOY.md) and [RECOVERY.md](RECOVERY.md). **For a new installation, use `init` instead of copying `.env.example`, not both.**

## 1. Create the configuration once

After obtaining the code and before the first run, check the host permissions: from the trusted root-owned project directory, run `sudo chmod 0750 cloud.sh backup.sh ops/*.sh`. Execute bits may be lost in Git and ZIP archives. All commands below are run by the administrator as root (or with `sudo` from the project directory). For the manual variant with Docker and gVisor installation, see [INSTALL-UBUNTU.md](INSTALL-UBUNTU.md). Do not copy `.env.example` before `init`.

```sh
./cloud.sh --help
./cloud.sh init
```

In a local terminal, enter your domain (a bare host name, e.g. `agent.example.com`), choose a provider, and answer `y` only for add-ons you have reviewed. Enter means `openai`, with extra profiles off. Do not enter passwords or keys in your answers. Instead of the dialog, you can pick **one** of the examples for a new installation (substitute your domain for `example.com`):

```sh
./cloud.sh init --domain example.com --provider ui
./cloud.sh init --domain example.com --provider openai
./cloud.sh init --domain example.com --provider muse
./cloud.sh init --domain example.com --provider chatgpt
./cloud.sh init --domain example.com --provider copilot --chatgpt
./cloud.sh init --domain example.com --provider gemini --browser --compute   # separate prepared test stand
```

`--domain` together with `--provider` disables the questions. The domain is saved as `DOMAIN` in `.env` and is used by Compose, Caddy (certificate issuance), and the `verify` check. `anthropic` and any combination of the `--browser --compute --copilot --chatgpt` flags are also allowed; a primary `chatgpt`/`copilot` automatically enables its own profile. `.env` stores `CLOUD_PROFILES=base` or, for example, `CLOUD_PROFILES=base,browser,compute,copilot,chatgpt`. This is a list of **files** after `compose.yaml` in the given order, not the `COMPOSE_PROFILES` variable. All subsequent commands read the same list. The flags are needed only for `init`.

`init` creates `.env` (0600) without replacing an existing file. Re-running it does not change keys or profiles; incompatible parameters or an unsupported file may cause a refusal. Do not delete `.env` to reconfigure: a new PostgreSQL password will not replace the existing database password. To change profiles, first make a backup, stop scheduling, wait for an empty queue, and run `./cloud.sh stop` with the **old** set. Then edit the list and related settings in a private editor and run `config`, `up`, `verify`. Disabled containers and volumes are not removed automatically.

## 2. Secrets and sign-in

* For `APP_PASSWORD` (sign-in), `SECRET_KEY`, and `POSTGRES_PASSWORD`, **three independent** values of 32 random bytes each (64 lowercase hex digits each) are generated. The CLI does not display them. In a private terminal with no session recording, open `.env` in a local editor without backup or swap files, e.g. `vim -n -i NONE -u NONE .env` if Vim is available. Find `APP_PASSWORD` and save it in your personal password manager. Protect a separate encrypted copy of `.env`. Do not use `cat`, `source`, tracing, screenshots, command arguments, chat, Git, or CI to transfer secrets. Docker and the host administrator have access to container variables; do not publish `inspect` output, logs, or the full `compose config`.
* For `muse`, set `MUSE_API_KEY` privately and leave `AI_API_KEY` and `AI_BASE_URL` empty. `muse-spark-1.3` is selected by default. For an additional connection, leave the primary profile as is and add `MUSE_API_KEY`. The key is set in `.env` (`MUSE_API_KEY`) or in the "Models and costs" interface.
* For `openai`, `anthropic`, and `gemini`, fill in `AI_API_KEY` and an available `AI_MODEL` manually in the editor. `AI_BASE_URL` is empty by default; a third-party HTTPS address will receive the key and the contents of requests. For a subscription, leave `AI_MODEL=auto`, `AI_API_KEY=<redacted> and `AI_BASE_URL=`. Authorization is separate, after startup — see [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md). ChatGPT needs a private loopback to 1455; do not publish the port. For Copilot, sign in as described there in a trusted terminal, passing all the selected `-f` files in the same order. Check your right of use and billing yourself.
* For `--browser`, set a narrow `BROWSER_HOSTS` list of allowed public sites. Only after accepting the standard sandbox, with no sign-ins or personal data — see [PILOT.md](PILOT.md). Leave the other optional fields empty until you configure them.
* **Before `up`**, complete [AUTH.md](AUTH.md): sync the time; only on a trusted personal computer, in a separate Python environment with `pyotp` and `qrcode[pil]`, run `python backend/enroll.py`. Scan the temporary QR locally in Google Authenticator and confirm the code. Protect the copy of `~/.shawarma-enrollment/owner_totp` separately. Transfer the file over a secure channel to `secrets/owner_totp` on the server (root directory 0700, regular file 10001:10001, 0400). Do not replace an existing binding. The CLI does not create TOTP and does not ask for the code.

**`.env` format:** only keys from `.env.example` plus `CLOUD_PROFILES`, one `KEY=value` line per key with no spaces around `=`, UTF-8 with LF, blank lines, and comments starting with `#`. Plain values use Latin letters, digits, and `_./:=,+@%|~-`. For `$`, `#`, spaces, and other characters, wrap the whole value in single quotes, with no nested single quotes or backslashes. Substitutions, `export`, escaping, and multi-line values are not supported. Only a regular owner file, 0600, up to 64 KiB, with no links. `cloud.sh` does not execute `.env`; for Docker it keeps only `PATH` and `HOME` from the environment and uses explicit `--env-file .env`, `-f`, and the local `/var/run/docker.sock`. Do not edit the settings or project files in parallel with commands.

## 3. Start and verify

```sh
./cloud.sh config
./cloud.sh up
./cloud.sh ps          # also ./cloud.sh status
./cloud.sh verify
```

* `config` validates the settings and calls a quiet `compose config -q`. `up` additionally checks the TOTP file, then runs `up -d --build --wait --wait-timeout 300`. Docker output is hidden so as not to expose secrets. A failure does not mean a rollback: check `status`. `stop` stops the stack without removing volumes; use `up` to start it again.
* `verify` requires one running container per service and `healthy` for db, redis, and api. It then checks the certificate and a `200` JSON response with `ok: true` from `https://<your-domain>/api/health` from this host, without redirects. If the certificate is still being issued, retry later. This does not check sign-in, the queue, the model, or reachability from a phone.
* From a personal device, check HTTPS, install the PWA, and sign in from it with `APP_PASSWORD` and a fresh six-digit code. Use "Remember this device" only on a personal device. Connect the chosen subscription if required. Separately check one harmless request and the completion of a background job, taking billing into account.

### Only on an empty gVisor test stand

For `compute`, the `config`, `up`, `verify`, and `compute-test` commands require `runsc` to be registered in Docker and check the runner profile (`runsc`, network `none`, read-only root). **There is no fallback to runc.** `ps`, `status`, and `stop` remain available if the runtime disappears. `verify` and `compute-test` also compare the running runner's parameters via Docker. The runtime name does not prove gVisor's authenticity or isolation. Check the host separately using [LAB.md](LAB.md) and [TOOLS.md](TOOLS.md).

Only on a separate test server with no user data and an empty queue, after independently verifying isolation:

```sh
./cloud.sh compute-test --test-stand
```

The command runs `exec -T worker python check_compute.py --test-stand`. Six PASS results are expected (sh, python, js, CSV recipe, extended job, default deadline; no partial files); the runner restarts several times. The flag is the operator's confirmation; the CLI does not detect whether data is present and does not block the queue. Never run it on a production installation.

### Checking the helper itself

`python3 -B -m unittest -v ops.test_cloud_cli` uses temporary directories, dummy values, a fake Docker command, and simulated HTTPS. This checks the CLI; it is **not** a Compose launch, real TLS, a mount-permission check, gVisor/Chromium acceptance, or provider authorization.
