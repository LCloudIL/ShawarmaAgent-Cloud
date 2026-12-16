# Security

ShawarmaAgent Cloud is a single-user server: one installation, one
owner, a public HTTPS address on your domain. The repository may be
private, but that does not make the site private.

## Threat model in brief

- Sign-in is protected by a password (`APP_PASSWORD`) **and** TOTP; optionally, Passkeys.
  A leak of one factor should not give access; a leak of both gives full access.
- Secrets: `.env` (0600), `secrets/owner_totp` (0400, API only), provider keys
  in encrypted storage (AES-256-GCM, the key is derived from
  `SECRET_KEY`). The host administrator and Docker have access to container
  variables — do not publish `docker inspect`, the full `compose config`, or
  raw logs.
- Agent code runs in a gVisor sandbox (read-only root, no direct
  internet, egress only through the authenticated egress proxy in the modes
  off / packages / approval / full). The agent browser is limited by the
  `BROWSER_POLICY` policy and SSRF protection against private networks. This reduces the risk but does not
  eliminate it: do not give the agent untrusted code and personal accounts without
  need; use approval cards.
- Chat data goes to the chosen AI providers under their terms. A third-party
  `AI_BASE_URL` receives the key and the contents of requests — connect only
  trusted addresses.

## Operating rules

1. Do not commit `.env`, `secrets/`, backups, or logs; `.gitignore`
   already covers the typical paths, but check `git status` before committing.
2. A unique password in a password manager, TOTP on a personal device,
   "remember this device" only on a personal phone.
3. Update Ubuntu, Docker, and images; watch free space.
4. Encrypted backups off the server plus a verified restore
   ([RECOVERY.md](RECOVERY.md)). Keep a copy of `.env` and `owner_totp` separately:
   without them, recovery may be impossible.
5. Do not expose PostgreSQL, Redis, the API, or Docker externally; publicly, only
   TCP/UDP 443.
6. If you suspect a leak: change `APP_PASSWORD` and `SECRET_KEY`,
   re-bind TOTP ([AUTH.md](AUTH.md)), revoke provider keys, and
   end other sessions in "Studio → Devices".

## Reporting a vulnerability

Do not publish vulnerability details or secrets in public issues. Contact the
maintainer privately through the channel indicated in the repository, and include:
the version, reproduction steps on a test installation, and an impact assessment. Do not
test vulnerabilities on other people's installations.
