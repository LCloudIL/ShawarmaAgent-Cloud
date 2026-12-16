/** Browser WebAuthn (Face ID / Touch ID Passkey) helpers. */

function b64uToBytes(s: string): Uint8Array {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64u(buf: ArrayBuffer | Uint8Array): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";
}

export async function registerPasskey(name: string): Promise<void> {
  if (!passkeysSupported()) throw new Error("This browser does not support Passkeys / Face ID.");
  const optRes = await fetch("/api/auth/passkeys/register/options", { method: "POST" });
  if (!optRes.ok) throw new Error("Could not start Passkey registration.");
  const opts = await optRes.json();

  const cred = (await navigator.credentials.create({
    publicKey: {
      ...opts,
      challenge: b64uToBytes(opts.challenge),
      user: { ...opts.user, id: b64uToBytes(opts.user.id) },
      excludeCredentials: (opts.excludeCredentials || []).map((c: { id: string; type: string }) => ({
        ...c,
        id: b64uToBytes(c.id),
      })),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Registration cancelled.");
  const resp = cred.response as AuthenticatorAttestationResponse;

  const spki = typeof resp.getPublicKey === "function" ? resp.getPublicKey() : null;
  const alg = typeof resp.getPublicKeyAlgorithm === "function" ? resp.getPublicKeyAlgorithm() : -7;

  const verifyRes = await fetch("/api/auth/passkeys/register/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: name.trim() || "Face ID / Passkey",
      credential_id: bytesToB64u(cred.rawId),
      client_data_json: bytesToB64u(resp.clientDataJSON),
      attestation_object: resp.attestationObject ? bytesToB64u(resp.attestationObject) : null,
      public_key_spki: spki ? bytesToB64u(spki) : null,
      alg,
    }),
  });
  if (!verifyRes.ok) {
    const d = await verifyRes.json().catch(() => ({}));
    throw new Error(d.detail || "The server rejected Passkey registration.");
  }
}

export async function loginWithPasskey(remember = true): Promise<void> {
  if (!passkeysSupported()) throw new Error("This browser does not support Passkeys.");
  const optRes = await fetch("/api/auth/passkeys/login/options", { method: "POST" });
  if (!optRes.ok) throw new Error("No Passkeys are linked yet.");
  const opts = await optRes.json();

  const cred = (await navigator.credentials.get({
    publicKey: {
      ...opts,
      challenge: b64uToBytes(opts.challenge),
      allowCredentials: (opts.allowCredentials || []).map((c: { id: string; type: string }) => ({
        ...c,
        id: b64uToBytes(c.id),
      })),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Sign-in cancelled.");
  const resp = cred.response as AuthenticatorAssertionResponse;

  const verifyRes = await fetch("/api/auth/passkeys/login/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      credential_id: bytesToB64u(cred.rawId),
      client_data_json: bytesToB64u(resp.clientDataJSON),
      authenticator_data: bytesToB64u(resp.authenticatorData),
      signature: bytesToB64u(resp.signature),
      remember,
    }),
  });
  if (!verifyRes.ok) {
    const d = await verifyRes.json().catch(() => ({}));
    throw new Error(d.detail || "Face ID / Passkey verification failed.");
  }
}
