// Single-owner Sign in with ChatGPT. Public client, Authorization Code with PKCE.
// OAuth state never goes through the language model or the PWA database.
import * as oidc from "openid-client";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const dynamic = "dynamic_agent_client",
  scope =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export const redirect = "http://127.0.0.1:1455/auth/callback";
const must = (x) => {
  if (!x) throw Error("Operation declined");
};
export function permitted(s) {
  const granted = new Set((s || "").split(" "));
  return [
    "chatgpt.tokens.use.direct",
    "resource.invoke",
    "offline_access",
  ].every((x) => granted.has(x));
}
async function config(id) {
  const metadata = await fetch(issuer + "/.well-known/openid-configuration", {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  must(metadata.ok);
  const info = await metadata.json();
  must(info.issuer === issuer && new URL(info.jwks_uri).protocol === "https:");
  if (info.revocation_endpoint)
    must(new URL(info.revocation_endpoint).origin === issuer);
  const conf = new oidc.Configuration(
    {
      ...info,
      authorization_endpoint: issuer + "/api/accounts/authorize",
      token_endpoint: issuer + "/api/accounts/oauth/token",
    },
    id,
    { token_endpoint_auth_method: "none" },
    oidc.None(),
  );
  oidc.enableNonRepudiationChecks(conf);
  conf.timeout = 20;
  return conf;
}
export async function completed(stream) {
  let result = "",
    seen = false,
    carry = "",
    count = 0;
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    count += chunk.length;
    must(count < 4e6);
    carry += chunk;
    const lines = carry.split(/\r?\n/);
    carry = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const body = line.slice(5).trim();
      if (!body || body === "[DONE]") continue;
      const e = JSON.parse(body);
      if (e.type === "response.output_text.delta") result += e.delta;
      if (["response.incomplete", "response.failed", "error"].includes(e.type))
        throw Error("No completion");
      if (e.type === "response.completed") {
        must(e.response?.status === "completed");
        seen = true;
        if (!result)
          result =
            e.response.output
              ?.flatMap((i) => i.content || [])
              .filter((m) => m.type === "output_text")
              .map((m) => m.text)
              .join("") || "";
      }
      must(result.length <= 100000);
    }
  }
  must(seen && result.trim());
  return { text: result };
}
export async function authorizeUrl(conf, info, attempt) {
  const first = !info.clientId;
  return oidc.buildAuthorizationUrl(conf, {
    redirect_uri: redirect,
    response_type: "code",
    scope,
    resource,
    nonce: attempt.nonce,
    state: attempt.state,
    code_challenge_method: "S256",
    code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
    ext_agent_host_id: info.host,
    ...(first ? { agent_name_hint: "ShawarmaAgentPWA" } : {}),
  });
}
export function registration(url, info, attempt) {
  must(
    url.origin + url.pathname === redirect &&
      attempt &&
      Date.now() < attempt.until,
  );
  const p = url.searchParams;
  must(
    p.getAll("state").length === 1 &&
      p.get("state") === attempt.state &&
      !p.has("error") &&
      p.getAll("code").length === 1 &&
      p.get("code") &&
      p.getAll("client_id").length <= 1,
  );
  const id = p.get("client_id") || info.clientId;
  must(
    typeof id === "string" &&
      id !== dynamic &&
      /^[\w-]{3,256}$/.test(id) &&
      (!info.clientId || id === info.clientId),
  );
  return id;
}
export class Owner {
  #info;
  #pending;
  #file;
  #queue = Promise.resolve();
  constructor(dir = "/state") {
    this.#file = dir + "/registration.json";
  }
  async init() {
    try {
      this.#info = JSON.parse(await fs.readFile(this.#file, "utf8"));
      must(this.#info.host?.startsWith("urn:uuid:"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      await this.#save({ host: "urn:uuid:" + randomUUID() });
    }
  }
  async #save(data) {
    const path = this.#file + "." + randomUUID();
    await fs.writeFile(path, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    await fs.rename(path, this.#file);
    this.#info = data;
  }
  #serial(f) {
    const result = this.#queue.then(f);
    this.#queue = result.catch(() => {});
    return result;
  }
  status() {
    return {
      connected: !!this.#info.grant && permitted(this.#info.grant.scope),
      plan: null,
    };
  }
  start() {
    return this.#serial(async () => {
      must(!this.status().connected);
      const conf = await config(this.#info.clientId || dynamic);
      const attempt = {
        verifier: oidc.randomPKCECodeVerifier(),
        nonce: oidc.randomNonce(),
        state: oidc.randomState(),
        until: Date.now() + 300000,
      };
      const page = await authorizeUrl(conf, this.#info, attempt);
      this.#pending = attempt;
      return { authorizationUrl: page.href };
    });
  }
  finish(url) {
    return this.#serial(async () => {
      const info = this.#info;
      const attempt = this.#pending;
      const id = registration(url, info, attempt);
      this.#pending = undefined;
      const conf = await config(id);
      const token = await oidc.authorizationCodeGrant(
        conf,
        url,
        {
          expectedState: attempt.state,
          expectedNonce: attempt.nonce,
          pkceCodeVerifier: attempt.verifier,
          idTokenExpected: true,
        },
        { resource },
      );
      const sub = token.claims()?.sub;
      must(
        sub &&
          (!info.subject || info.subject === sub) &&
          permitted(token.scope) &&
          token.refresh_token &&
          token.access_token &&
          token.expires_in > 0,
      );
      await this.#save({
        host: info.host,
        clientId: id,
        subject: sub,
        grant: {
          access_token: token.access_token,
          refresh_token: token.refresh_token,
          id_token: token.id_token,
          scope: token.scope,
          expires: Date.now() + 1000 * token.expires_in,
        },
      });
    });
  }
  logout() {
    return this.#serial(async () => {
      this.#pending = undefined;
      const { grant, ...rest } = this.#info;
      let revoked = true;
      if (grant) {
        try {
          await oidc.tokenRevocation(
            await config(rest.clientId),
            grant.refresh_token,
            { token_type_hint: "refresh_token" },
          );
        } catch {
          revoked = false;
        }
      }
      await this.#save(rest);
      return { ok: true, revoked };
    });
  }
  async #access() {
    return this.#serial(async () => {
      const info = this.#info,
        old = info.grant;
      must(old && permitted(old.scope));
      if (old.expires > Date.now() + 45000) return old.access_token;
      const conf = await config(info.clientId);
      let t;
      try {
        t = await oidc.refreshTokenGrant(conf, old.refresh_token, { resource });
      } catch (e) {
        if (e.error === "invalid_grant") {
          const { grant, ...rest } = info;
          await this.#save(rest);
        }
        throw Error("Sign in required");
      }
      const granted = t.scope || old.scope;
      must(
        permitted(granted) &&
          t.refresh_token &&
          t.access_token &&
          t.expires_in > 0 &&
          (!t.id_token || t.claims()?.sub === info.subject),
      );
      await this.#save({
        ...info,
        grant: {
          access_token: t.access_token,
          refresh_token: t.refresh_token,
          id_token: t.id_token || old.id_token,
          scope: granted,
          expires: Date.now() + 1000 * t.expires_in,
        },
      });
      return t.access_token;
    });
  }
  async #api(path, payload) {
    const access = await this.#access();
    const r = await fetch(resource + path, {
      method: payload ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + access,
        "Content-Type": "application/json",
      },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(95000),
      redirect: "error",
    });
    must(r.ok);
    return r;
  }
  async models() {
    const body = await (await this.#api("/models")).json();
    return {
      models: body.models
        .filter(
          (x) =>
            x.visibility === "list" && /^[a-zA-Z0-9._-]{1,140}$/.test(x.slug),
        )
        .map((x) => x.slug)
        .slice(0, 100),
    };
  }
  async generate(data) {
    const { messages, model } = data;
    must(
      Array.isArray(messages) &&
        messages.length > 0 &&
        messages.length <= 100 &&
        messages.every(
          (m) =>
            ["system", "assistant", "user"].includes(m.role) &&
            typeof m.content === "string",
        ),
    );
    const catalog = await this.models();
    const chosen = model === "auto" ? catalog.models[0] : model;
    must(chosen && catalog.models.includes(chosen));
    const r = await this.#api("/responses", {
      model: chosen,
      input: messages.map((m) => ({
        role: m.role === "system" ? "developer" : m.role,
        content: m.content,
      })),
      store: false,
      stream: true,
    });
    return completed(r.body);
  }
}
