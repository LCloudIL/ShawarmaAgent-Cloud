# Contributing

Thanks for your interest. The project is a single-user self-hosted agent; changes
are judged by whether they break existing installations and their data.

## Before you start

- Do not send secrets, `.env`, logs with data, or personal domains/addresses in
  issues and PRs. Use `example.com` for examples.
- Discuss large changes in an issue first: what changes, what it affects,
  how it is verified, what happens to existing data on upgrade.
- Vulnerabilities — privately, see [SECURITY.md](SECURITY.md).

## Local checks

```bash
# backend (Python 3.12 and the dependencies from backend/requirements.txt are needed)
python -m pytest backend -q
python3 -m unittest discover -s ops -p test_cloud_cli.py

# frontend
cd frontend && npm ci && npm run build && node layout-check.mjs
```

CI (`.github/workflows/check.yml`) runs the same checks plus browser
scenarios and container builds. The PR must be green.

## Change rules

- Small logical commits; the message explains "why", not just "what".
- Fix tests honestly for the new reality instead of silencing them: if behavior
  changed intentionally, update the test and explain it in the PR.
- Data migrations must survive upgrading an existing installation:
  `ALTER TABLE ... IF NOT EXISTS`, default values, backward-compatible
  reading. Deleting data only by a separate explicit decision.
- Sandbox: no fallback from gVisor `runsc` to runc and no direct
  internet bypassing the egress proxy.
- Documentation is updated in the same PR as the behavior. The interface and docs are
  in English; code, identifiers, and commits may also be in English.
- The contribution license is GPL-3.0, like the whole project ([LICENSE](LICENSE)).
