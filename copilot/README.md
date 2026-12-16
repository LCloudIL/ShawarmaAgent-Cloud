# ShawarmaAgentPWA: personal GitHub Copilot adapter

An optional service for **one owner and one account**. This is not a multi-user gateway. Messages go to GitHub Copilot; its terms, quotas, possible additional billing, and organization restrictions apply. The adapter does not use third-party API keys and does not switch to another service on error.

## Connecting

1. Build the image from the `copilot/` directory. Connect the service only to the trusted API network, with no `ports`, external proxy, or direct browser access. The HTTP interface has no authorization of its own: **the API must check owner rights** for all three routes. Outbound HTTPS to GitHub/Copilot is required.
2. For `/state`, use a separate empty protected volume accessible only to the `node` user (UID/GID 1000:1000, directory `0700`); `HOME=/state`. Do not mount the repository, the host home directory, the Docker socket, or user sign-in files. Do not pass keys, tokens, `.env`, or provider settings. For a read-only root filesystem, provide a temporary `/tmp`. Do not include the volume in ShawarmaAgentPWA backups or diagnostics.
3. Only the owner, in a private terminal, runs the official CLI in the already running container. If the Compose service is named `copilot`:

   ```sh
   docker compose -f compose.yaml -f copilot.yaml exec copilot copilot login --device-code
   ```

   Follow the GitHub prompts in your browser. Do not forward the device code or enter it into ShawarmaAgentPWA. The container usually has no system keychain: the CLI may offer unencrypted storage in the volume. The SDK in `empty` mode disables the system key store. If storage on the protected volume is unacceptable, cancel sign-in and leave the integration disabled. Do not copy sign-in data manually.
4. Check the connection through the ShawarmaAgentPWA API. `connected: true` means the SDK sees the user's sign-in, but does not guarantee model access or available quota. To disconnect, sign out through the API, then stop the service. If the SDK did not confirm sign-out, use the official CLI (`/logout` in interactive mode) and check the status. Stopping the container alone does not erase the volume state.

## Internal HTTP, port 8787

- `GET /status` → `{"connected":true,"plan":null}`. `getAuthStatus()` is checked without generation; this method does not report the plan type. The account name and other details are not returned.
- `POST /generate`, `Content-Type: application/json` → `{"text":"…"}`. Example body: `{"model":"auto","messages":[{"role":"user","content":"Hello!"}]}`. `auto` leaves the default choice to the SDK. An explicit model needs its identifier from the Copilot catalog. Only strings with the `system`, `user`, and `assistant` roles are allowed, with at least one user message required. Maximum 128 messages and a 256 KiB body. The dialog is passed as one textual JSON transcript, without attachments.
- `POST /logout` with no body or with JSON `{}` → `{"connected":false,"plan":null}`. The active account sign-out command `session.rpc.accounts.set` is used without reading credentials. This is a local sign-out, not a revocation of the app's permissions on the GitHub website.
- On error, a non-2xx HTTP status and a generic message. Do not retry generation automatically after a timeout: the request may have been billed. At most one generation or sign-out at a time; exceeding this gives 429. The maximum generation wait is 110 s.

## Restrictions and verification

`empty` mode, local stdio, an isolated process environment, and only the `user` sign-in type. Tools, MCP, configuration loading, skills, agents, model shell access, and permission requests are disabled. Before sending text, the manual permission mode, the model source, and the **initialized empty** tool list are checked. If the SDK did not confirm the restrictions, the text is not sent. Do not weaken the checks to bypass a refusal. The service does not log requests or errors; the process output streams are disabled in the container. The session is deleted via the SDK at the end of the request. On a crash, SDK state, including dialog fragments, may remain in `/state`.

`@github/copilot-sdk` 1.0.34 and the corresponding CLI 1.0.112 are pinned. On npm, the `@github/copilot-sdk` package is marked deprecated in favor of `@microsoft/copilot-sdk`; there is no automatic migration. Before updating, re-check the restrictions and RPC, especially the experimental tool-check and sign-out methods.

Tests with a simulated SDK and loopback HTTP do not run the CLI or contact GitHub. Node.js 24 is enough for `npm test`. Type checking after installing dependencies: `npm ci --omit=optional --ignore-scripts && npm run check`. For the image, unlike the tests, the platform packages from `optionalDependencies` are required.

Links: [user sign-in in the SDK](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate), [CLI sign-in command](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference), [pinned SDK version](https://www.npmjs.com/package/@github/copilot-sdk/v/1.0.34).
