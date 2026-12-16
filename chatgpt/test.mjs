import test from "node:test";
import assert from "node:assert/strict";
import * as oidc from "openid-client";
import {
  completed,
  registration,
  authorizeUrl,
  permitted,
  redirect,
  Owner,
} from "./client.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const fake = {
  issuer: "https://auth.openai.com",
  authorization_endpoint: "https://auth.openai.com/api/accounts/authorize",
};
test("public-client authorization uses S256, loopback and explicit plan consent", async () => {
  const attempt = {
    nonce: oidc.randomNonce(),
    state: oidc.randomState(),
    verifier: oidc.randomPKCECodeVerifier(),
  };
  const conf = new oidc.Configuration(
    fake,
    "dynamic_agent_client",
    {},
    oidc.None(),
  );
  const url = await authorizeUrl(
    conf,
    { host: "urn:uuid:" + crypto.randomUUID() },
    attempt,
  );
  assert.equal(url.searchParams.get("redirect_uri"), redirect);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(permitted(url.searchParams.get("scope")));
  assert.ok(!permitted("openid email profile"));
  assert.equal(url.searchParams.get("agent_name_hint"), "ShawarmaAgentPWA");
});
test("reject missing state, wrong callback and mismatched registration", () => {
  const attempt = { state: "test", until: Date.now() + 1e4 };
  const u = new URL(redirect + "?state=test&code=dummy&client_id=test_id");
  assert.equal(registration(u, {}, attempt), "test_id");
  assert.throws(() => registration(u, { clientId: "other" }, attempt));
  u.searchParams.delete("state");
  assert.throws(() => registration(u, {}, attempt));
  assert.throws(() =>
    registration(new URL("https://example.org/"), {}, attempt),
  );
});
test("accept only completed Responses stream", async () => {
  function body(lines) {
    return new Response(
      lines.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
    ).body;
  }
  const events = [{ type: "response.output_text.delta", delta: "Answer" }];
  await assert.rejects(completed(body(events)));
  assert.equal(
    (
      await completed(
        body([
          ...events,
          { type: "response.completed", response: { status: "completed" } },
        ]),
      )
    ).text,
    "Answer",
  );
});
test("fresh installation remains disconnected and cannot generate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "siwc-test-"));
  try {
    const a = new Owner(dir);
    await a.init();
    assert.equal(a.status().connected, false);
    await assert.rejects(a.models());
    await a.logout();
    const b = new Owner(dir);
    await b.init();
    assert.equal(b.status().connected, false);
  } finally {
    await rm(dir, { recursive: true });
  }
});
