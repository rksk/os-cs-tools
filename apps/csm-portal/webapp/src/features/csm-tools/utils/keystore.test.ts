// Copyright (c) 2026 WSO2 LLC. (https://www.wso2.com).
//
// WSO2 LLC. licenses this file to you under the Apache License,
// Version 2.0 (the "License"); you may not use this file except
// in compliance with the License.
// You may obtain a copy of the License at
//
// http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

import { afterEach, describe, expect, it, vi } from "vitest";
import { base64ToBytes, concatBytes } from "./asn1";
import { MAX_SAFE_CONTAINERS, MAX_TOTAL_ITERATIONS, readKeystore } from "./keystore";
import {
  AES_P12_BASE64,
  JDK_P12_BASE64,
  KEY_JKS_BASE64,
  LEGACY_P12_BASE64,
  PLAIN_P12_BASE64,
  RC2_P12_BASE64,
  RSA_CERT_PEM,
  STORE_PASSWORD,
  TRUST_JKS_BASE64,
} from "./testFixtures";
import { parseCertificate } from "./x509";

const bytes = (base64: string): Uint8Array => base64ToBytes(base64) as Uint8Array;
const commonName = (der: Uint8Array): string | undefined => parseCertificate(der).subject.find((a) => a.name === "CN")?.value;

describe("readKeystore: JKS", () => {
  it("lists the trusted certificates and checks the store password", async () => {
    const result = await readKeystore(bytes(TRUST_JKS_BASE64), STORE_PASSWORD);
    if (!result.ok) throw new Error(result.error);
    expect(result.value.format).toBe("JKS");
    expect(result.value.passwordChecked).toBe(true);
    // The order is the file's own (Java writes a hash table), so compare by alias.
    const byAlias = new Map(result.value.entries.map((e) => [e.alias, e]));
    expect([...byAlias.keys()].sort()).toEqual(["example-cert", "example-root"]);
    expect(result.value.entries.every((e) => e.kind === "certificate" && e.certificates.length === 1)).toBe(true);
    expect(commonName(byAlias.get("example-cert")!.certificates[0])).toBe("example.test");
    expect(commonName(byAlias.get("example-root")!.certificates[0])).toBe("Example Test Root CA");
    expect(result.value.entries[0].created?.getUTCFullYear()).toBeGreaterThanOrEqual(2026);
  });

  it("reads without a password but says the password was not checked", async () => {
    const result = await readKeystore(bytes(TRUST_JKS_BASE64), "");
    expect(result.ok && result.value.passwordChecked).toBe(false);
    expect(result.ok && result.value.entries).toHaveLength(2);
  });

  it("rejects a wrong password", async () => {
    expect(await readKeystore(bytes(TRUST_JKS_BASE64), "nope-wrong")).toEqual({
      ok: false,
      error: "Wrong password, or the file has been modified.",
    });
  });

  it("shows a private key entry as its alias and chain, without touching the key", async () => {
    const result = await readKeystore(bytes(KEY_JKS_BASE64), STORE_PASSWORD);
    if (!result.ok) throw new Error(result.error);
    expect(result.value.entries).toHaveLength(1);
    expect(result.value.entries[0]).toMatchObject({ alias: "example-key", kind: "private-key" });
    expect(commonName(result.value.entries[0].certificates[0])).toBe("keyentry.example.test");
  });

  it("reports a truncated file instead of crashing", async () => {
    const cut = bytes(TRUST_JKS_BASE64).subarray(0, 300);
    const result = await readKeystore(cut, "");
    expect(result.ok).toBe(false);
  });
});

describe("readKeystore: PKCS#12", () => {
  it("opens a file with AES-encrypted certificates and an encrypted key, grouping the key with its certificate", async () => {
    const result = await readKeystore(bytes(AES_P12_BASE64), STORE_PASSWORD);
    if (!result.ok) throw new Error(result.error);
    expect(result.value.format).toBe("PKCS#12");
    expect(result.value.passwordChecked).toBe(true);
    const [key, extra] = result.value.entries;
    expect(key).toMatchObject({ alias: "example-root", kind: "private-key" });
    expect(commonName(key.certificates[0])).toBe("Example Test Root CA");
    expect(extra).toMatchObject({ alias: "(no alias)", kind: "certificate" });
    expect(commonName(extra.certificates[0])).toBe("example.test");
    expect(result.value.entries).toHaveLength(2);
  });

  it("rejects a wrong password for an encrypted file", async () => {
    expect(await readKeystore(bytes(AES_P12_BASE64), "nope-wrong")).toEqual({ ok: false, error: "Wrong password, or the file has been modified." });
    expect(await readKeystore(bytes(AES_P12_BASE64), "")).toEqual({ ok: false, error: "Wrong password, or the file has been modified." });
  });

  it("opens a truststore whose certificates are not encrypted, and still checks the MAC", async () => {
    const result = await readKeystore(bytes(PLAIN_P12_BASE64), STORE_PASSWORD);
    if (!result.ok) throw new Error(result.error);
    expect(result.value.entries.map((e) => [e.alias, e.kind])).toEqual([["(no alias)", "certificate"]]);
    expect(result.value.passwordChecked).toBe(true);
    expect(commonName(result.value.entries[0].certificates[0])).toBe("example.test");
    expect(await readKeystore(bytes(PLAIN_P12_BASE64), "nope-wrong")).toMatchObject({ ok: false });
  });

  it("opens a file written by a JDK keytool (PBES2, 100000-iteration MAC)", async () => {
    const result = await readKeystore(bytes(JDK_P12_BASE64), STORE_PASSWORD);
    if (!result.ok) throw new Error(result.error);
    expect(result.value.entries).toHaveLength(1);
    expect(result.value.entries[0]).toMatchObject({ alias: "example-key", kind: "private-key" });
    expect(commonName(result.value.entries[0].certificates[0])).toBe("keyentry.example.test");
  });

  it("refuses legacy 3DES and RC2 files with an explanation rather than a partial list", async () => {
    for (const file of [LEGACY_P12_BASE64, RC2_P12_BASE64]) {
      const result = await readKeystore(bytes(file), STORE_PASSWORD);
      expect(result).toEqual({ ok: false, error: expect.stringMatching(/legacy cipher \(3DES or RC2\)/) });
    }
  });

  it("does not report a wrong password for a legacy file before checking the MAC", async () => {
    expect(await readKeystore(bytes(LEGACY_P12_BASE64), "nope-wrong")).toEqual({
      ok: false,
      error: "Wrong password, or the file has been modified.",
    });
  });
});

describe("readKeystore: other input", () => {
  it("names the problem for PEM text, unknown bytes, empty and oversize input", async () => {
    expect(await readKeystore(new TextEncoder().encode(RSA_CERT_PEM), "")).toEqual({ ok: false, error: expect.stringMatching(/PEM text file/) });
    expect(await readKeystore(new Uint8Array([1, 2, 3, 4, 5]), "")).toEqual({ ok: false, error: expect.stringMatching(/Not a recognised keystore/) });
    expect(await readKeystore(new Uint8Array([0xce, 0xce, 0xce, 0xce, 0, 0, 0, 0]), "")).toEqual({ ok: false, error: expect.stringMatching(/JCEKS/) });
    expect(await readKeystore(new Uint8Array(2), "")).toMatchObject({ ok: false });
    expect(await readKeystore(new Uint8Array(10 * 1024 * 1024 + 1), "")).toEqual({ ok: false, error: expect.stringMatching(/larger than 10 MB/) });
    const damaged = bytes(PLAIN_P12_BASE64).slice(0, 200);
    expect(await readKeystore(damaged, "x")).toMatchObject({ ok: false });
  });
});

describe("readKeystore: PKCS#12 work limits", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const hex = (text: string): Uint8Array => Uint8Array.from(text.match(/../g) ?? [], (b) => parseInt(b, 16));
  const tlv = (tag: number, ...parts: Uint8Array[]): Uint8Array => {
    const body = concatBytes(...parts);
    if (body.length < 0x80) return concatBytes(Uint8Array.of(tag, body.length), body);
    return concatBytes(Uint8Array.of(tag, 0x82, body.length >> 8, body.length & 0xff), body);
  };
  const integer = (value: number): Uint8Array => {
    const bytes: number[] = [];
    for (let n = value; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
    if (bytes.length === 0 || bytes[0] & 0x80) bytes.unshift(0);
    return tlv(0x02, Uint8Array.from(bytes));
  };
  const PASSWORD = "pw-test";
  const SALT = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  const IV = Uint8Array.from({ length: 16 }, (_, i) => 100 + i);

  /** An EncryptedData container holding an empty SafeContents, written with PBES2 (PBKDF2-SHA256 + AES-256-CBC). */
  async function encryptedContainer(iterations: number): Promise<Uint8Array> {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(PASSWORD), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: SALT, iterations, hash: "SHA-256" }, base, { name: "AES-CBC", length: 256 }, false, ["encrypt"]);
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: IV }, key, new Uint8Array(hex("3000"))));
    const algorithm = tlv(
      0x30,
      hex("06092a864886f70d01050d"),
      tlv(
        0x30,
        tlv(0x30, hex("06092a864886f70d01050c"), tlv(0x30, tlv(0x04, SALT), integer(iterations), tlv(0x30, hex("06082a864886f70d0209")))),
        tlv(0x30, hex("060960864801650304012a"), tlv(0x04, IV)),
      ),
    );
    const encryptedContent = tlv(0x30, hex("06092a864886f70d010701"), algorithm, tlv(0x80, cipher));
    return tlv(0x30, hex("06092a864886f70d010706"), tlv(0xa0, tlv(0x30, hex("020100"), encryptedContent)));
  }

  /** A PKCS#12 file with no MAC and the given containers. */
  const pfx = (containers: Uint8Array[]): Uint8Array =>
    tlv(0x30, hex("020103"), tlv(0x30, hex("06092a864886f70d010701"), tlv(0xa0, tlv(0x04, tlv(0x30, ...containers)))));

  it("reads a file whose containers fit the budget", async () => {
    const result = await readKeystore(pfx([await encryptedContainer(1000), await encryptedContainer(1000)]), PASSWORD);
    expect(result).toEqual({ ok: true, value: { format: "PKCS#12", entries: [], passwordChecked: false } });
  });

  it("refuses a file whose containers together exceed the total iteration budget", async () => {
    // Each container is under the per-item cap, but 15 of them are over the total.
    const each = Math.floor(MAX_TOTAL_ITERATIONS / 14);
    const container = await encryptedContainer(each);
    const deriveKey = vi.spyOn(crypto.subtle, "deriveKey");
    const result = await readKeystore(pfx(Array.from({ length: 15 }, () => container)), PASSWORD);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/more key-derivation work in total/) });
    // The 15th is refused before it is derived.
    expect(deriveKey).toHaveBeenCalledTimes(14);
    deriveKey.mockRestore();
  });

  it("refuses more safe containers than the cap", async () => {
    const result = await readKeystore(pfx(Array.from({ length: MAX_SAFE_CONTAINERS + 1 }, () => tlv(0x30, hex("06092a864886f70d010701"), tlv(0xa0, tlv(0x04, hex("3000")))))), PASSWORD);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/more than 16 safe containers/) });
    const atCap = await readKeystore(pfx(Array.from({ length: MAX_SAFE_CONTAINERS }, () => tlv(0x30, hex("06092a864886f70d010701"), tlv(0xa0, tlv(0x04, hex("3000")))))), PASSWORD);
    expect(atCap.ok).toBe(true);
  });

  it("stops before doing any work when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const file = pfx([await encryptedContainer(1000)]);
    const deriveKey = vi.spyOn(crypto.subtle, "deriveKey");
    const result = await readKeystore(file, PASSWORD, controller.signal);
    expect(result).toEqual({ ok: false, error: "Opening the keystore was cancelled." });
    expect(deriveKey).not.toHaveBeenCalled();
    deriveKey.mockRestore();
  });

  it("stops a long container derivation sequence when aborted part-way", async () => {
    const container = await encryptedContainer(1000);
    const controller = new AbortController();
    const original = crypto.subtle.deriveKey.bind(crypto.subtle);
    const deriveKey = vi.spyOn(crypto.subtle, "deriveKey").mockImplementation(((...args: Parameters<typeof original>) => {
      controller.abort();
      return original(...args);
    }) as typeof original);
    const result = await readKeystore(pfx(Array.from({ length: 8 }, () => container)), PASSWORD, controller.signal);
    expect(result).toEqual({ ok: false, error: "Opening the keystore was cancelled." });
    expect(deriveKey).toHaveBeenCalledTimes(1);
    deriveKey.mockRestore();
  });

  it("stops the MAC key derivation loop when aborted", async () => {
    const controller = new AbortController();
    const original = crypto.subtle.digest.bind(crypto.subtle);
    let calls = 0;
    const digest = vi.spyOn(crypto.subtle, "digest").mockImplementation(((...args: Parameters<typeof original>) => {
      calls += 1;
      if (calls === 10) controller.abort();
      return original(...args);
    }) as typeof original);
    const result = await readKeystore(bytes(JDK_P12_BASE64), STORE_PASSWORD, controller.signal);
    expect(result).toEqual({ ok: false, error: "Opening the keystore was cancelled." });
    // The file's MAC asks for 100000 iterations; it stopped almost at once.
    expect(calls).toBeLessThan(50);
    digest.mockRestore();
  });
});
