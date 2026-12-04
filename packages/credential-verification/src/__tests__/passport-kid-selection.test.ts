import { exportJWK, exportPKCS8, generateKeyPair, importPKCS8, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { verifyPassportSignature } from "../passport-signature-verification";

// Checklist 1.6.10 (packages half): kid-based did:web method selection (issuer-key-<suffix> namespace), with #issuer-key fallback.

const ISSUER = "did:web:sandbox.fence.dev";

async function keyPair() {
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  return { pem: await exportPKCS8(privateKey), jwk: await exportJWK(publicKey) };
}

async function sign(pem: string, kid?: string) {
  const key = await importPKCS8(pem, "ES256");
  return new SignJWT({ issuer: ISSUER })
    .setProtectedHeader(kid === undefined ? { alg: "ES256" } : { alg: "ES256", kid })
    .sign(key);
}

function fetching(methods: { fragment: string; jwk: Record<string, unknown> }[]) {
  const document = {
    verificationMethod: methods.map((m) => ({ id: `${ISSUER}#${m.fragment}`, publicKeyJwk: m.jwk })),
  };
  return vi.fn(() => Promise.resolve(new Response(JSON.stringify(document), { status: 200 })));
}

describe("verifyPassportSignature() — kid-based key selection", () => {
  it("verifies passports signed under either of two methods in one document", async () => {
    const oldKey = await keyPair();
    const newKey = await keyPair();
    const fetchImpl = fetching([
      { fragment: "issuer-key-2026-08", jwk: oldKey.jwk },
      { fragment: "issuer-key-2026-12", jwk: newKey.jwk },
    ]);

    const oldToken = await sign(oldKey.pem, "issuer-key-2026-08");
    const newToken = await sign(newKey.pem, "issuer-key-2026-12");

    await expect(verifyPassportSignature(oldToken, "test", fetchImpl)).resolves.toBe(true);
    await expect(verifyPassportSignature(newToken, "test", fetchImpl)).resolves.toBe(true);
  });

  it("prefers the kid match over #issuer-key when both exist", async () => {
    const legacy = await keyPair();
    const rotated = await keyPair();
    const fetchImpl = fetching([
      { fragment: "issuer-key", jwk: legacy.jwk },
      { fragment: "issuer-key-2026-12", jwk: rotated.jwk },
    ]);

    await expect(verifyPassportSignature(await sign(rotated.pem, "issuer-key-2026-12"), "test", fetchImpl)).resolves.toBe(true);
    await expect(verifyPassportSignature(await sign(legacy.pem, "issuer-key-2026-08"), "test", fetchImpl)).resolves.toBe(true);
  });

  it("falls back to #issuer-key when the passport has no kid", async () => {
    const key = await keyPair();
    const fetchImpl = fetching([{ fragment: "issuer-key", jwk: key.jwk }]);

    await expect(verifyPassportSignature(await sign(key.pem), "test", fetchImpl)).resolves.toBe(true);
  });

  it("falls back to #issuer-key when the kid matches no method", async () => {
    const key = await keyPair();
    const fetchImpl = fetching([{ fragment: "issuer-key", jwk: key.jwk }]);

    await expect(verifyPassportSignature(await sign(key.pem, "issuer-key-2026-08"), "test", fetchImpl)).resolves.toBe(true);
  });

  it("rejects a passport whose kid selects a method that did not sign it", async () => {
    const signer = await keyPair();
    const other = await keyPair();
    const fetchImpl = fetching([
      { fragment: "issuer-key-2026-08", jwk: other.jwk },
      { fragment: "issuer-key-2026-12", jwk: signer.jwk },
    ]);

    await expect(verifyPassportSignature(await sign(signer.pem, "issuer-key-2026-08"), "test", fetchImpl)).resolves.toBe(false);
  });

  it("never lets a kid select another role's key, including versioned names like #status-key-2", async () => {
    const roles = ["decision-key", "status-key", "decision-key-2", "status-key-2"];
    for (const role of roles) {
      const key = await keyPair();
      const fetchImpl = fetching([{ fragment: role, jwk: key.jwk }]);
      await expect(verifyPassportSignature(await sign(key.pem, role), "test", fetchImpl)).resolves.toBe(false);
    }
  });

  it("only honours a kid inside the issuer-key- namespace — an arbitrary fragment is ignored and #issuer-key is used", async () => {
    const legacy = await keyPair();
    const stray = await keyPair();
    const fetchImpl = fetching([
      { fragment: "issuer-key", jwk: legacy.jwk },
      { fragment: "fence-issuer-2026-12", jwk: stray.jwk },
    ]);

    await expect(verifyPassportSignature(await sign(stray.pem, "fence-issuer-2026-12"), "test", fetchImpl)).resolves.toBe(false);
    await expect(verifyPassportSignature(await sign(legacy.pem, "fence-issuer-2026-12"), "test", fetchImpl)).resolves.toBe(true);
  });
});
