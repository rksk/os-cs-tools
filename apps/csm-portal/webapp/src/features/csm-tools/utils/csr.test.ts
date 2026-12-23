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

import { describe, expect, it } from "vitest";
import { children, concatBytes, parseDer, pemBlocks, toPem } from "./asn1";
import { decodeCsr, generateCsr, type CsrOptions } from "./csr";
import { EC_CSR_PEM, RSA_CERT_PEM, RSA_CSR_PEM } from "./testFixtures";

const BASE: CsrOptions = {
  commonName: "csr.example.test",
  organization: "Example Org",
  organizationalUnit: "",
  locality: "",
  state: "",
  country: "us",
  email: "jane.doe@example.com",
  subjectAltNames: ["csr.example.test", "192.0.2.7", "2001:db8::1", "jane.doe@example.com", "https://csr.example.test/id"],
  key: "ec-p256",
  hash: "SHA-256",
};

describe("decodeCsr", () => {
  it("reads an RSA request made by openssl, with its SANs and a valid signature", async () => {
    const result = await decodeCsr(RSA_CSR_PEM);
    if (!result.ok) throw new Error(result.error);
    const csr = result.value;
    expect(csr.version).toBe(1);
    expect(csr.subjectText).toContain("CN=example.test");
    expect(csr.subjectText).toContain("emailAddress=jane.doe@example.com");
    expect(csr.publicKey).toEqual({ algorithm: "RSA", sizeBits: 2048 });
    expect(csr.signatureAlgorithm).toBe("SHA-256 with RSA");
    expect(csr.subjectAltNames).toEqual([
      "DNS:example.test",
      "DNS:www.example.test",
      "IP:192.0.2.10",
      "email:jane.doe@example.com",
      "URI:https://example.test/id",
    ]);
    expect(csr.requestedExtensions.map((e) => e.name)).toContain("Key Usage");
    expect(csr.signatureValid).toBe(true);
    expect(csr.sha256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it("reads an EC request signed with SHA-384 and checks that signature too", async () => {
    const result = await decodeCsr(EC_CSR_PEM);
    if (!result.ok) throw new Error(result.error);
    expect(result.value.publicKey).toEqual({ algorithm: "EC", curve: "P-256 (prime256v1)", sizeBits: 256 });
    expect(result.value.signatureAlgorithm).toBe("ECDSA with SHA-384");
    expect(result.value.subjectAltNames).toEqual(["DNS:ec.example.test", "DNS:alt.example.test"]);
    expect(result.value.signatureValid).toBe(true);
  });

  it("reports a request whose content was altered as having a bad signature", async () => {
    const der = new Uint8Array(pemBlocks(EC_CSR_PEM)[0].der);
    const at = new TextDecoder("latin1").decode(der).indexOf("Example Org");
    expect(at).toBeGreaterThan(0);
    der[at] = "X".charCodeAt(0);
    const result = await decodeCsr(toPem(der, "CERTIFICATE REQUEST"));
    if (!result.ok) throw new Error(result.error);
    expect(result.value.subjectText).toContain("O=Xxample Org");
    expect(result.value.signatureValid).toBe(false);
  });

  it("rejects a certificate, a private key and garbage", async () => {
    expect(await decodeCsr(RSA_CERT_PEM)).toEqual({ ok: false, error: expect.stringMatching(/No certificate request found/) });
    expect(await decodeCsr("-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----")).toEqual({
      ok: false,
      error: expect.stringMatching(/private key/),
    });
    expect(await decodeCsr("AQIDBA==")).toEqual({ ok: false, error: expect.stringMatching(/^Could not read the request/) });
  });
});

describe("generateCsr", () => {
  it("makes an EC request that decodes with the subject, SANs and a valid signature", async () => {
    const result = await generateCsr(BASE);
    if (!result.ok) throw new Error(result.error);
    expect(result.value.csrPem).toMatch(/^-----BEGIN CERTIFICATE REQUEST-----\n/);
    expect(result.value.privateKeyPem).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
    const decoded = await decodeCsr(result.value.csrPem);
    if (!decoded.ok) throw new Error(decoded.error);
    expect(decoded.value.subjectText).toBe("C=US, O=Example Org, CN=csr.example.test, emailAddress=jane.doe@example.com");
    expect(decoded.value.subjectAltNames).toEqual([
      "DNS:csr.example.test",
      "IP:192.0.2.7",
      "IP:2001:db8:0:0:0:0:0:1",
      "email:jane.doe@example.com",
      "URI:https://csr.example.test/id",
    ]);
    expect(decoded.value.publicKey.algorithm).toBe("EC");
    expect(decoded.value.signatureAlgorithm).toBe("ECDSA with SHA-256");
    expect(decoded.value.signatureValid).toBe(true);
  });

  it("makes an RSA request with the chosen hash and no SANs", async () => {
    const result = await generateCsr({ ...BASE, key: "rsa-2048", hash: "SHA-384", subjectAltNames: [], organization: "", email: "" });
    if (!result.ok) throw new Error(result.error);
    const decoded = await decodeCsr(result.value.csrPem);
    if (!decoded.ok) throw new Error(decoded.error);
    expect(decoded.value.subjectText).toBe("C=US, CN=csr.example.test");
    expect(decoded.value.publicKey).toEqual({ algorithm: "RSA", sizeBits: 2048 });
    expect(decoded.value.signatureAlgorithm).toBe("SHA-384 with RSA");
    expect(decoded.value.subjectAltNames).toEqual([]);
    expect(decoded.value.signatureValid).toBe(true);
  });

  it("supports P-384 and P-521 keys", async () => {
    for (const [key, hash] of [["ec-p384", "SHA-384"], ["ec-p521", "SHA-512"]] as const) {
      const result = await generateCsr({ ...BASE, key, hash });
      if (!result.ok) throw new Error(result.error);
      const decoded = await decodeCsr(result.value.csrPem);
      expect(decoded.ok && decoded.value.signatureValid).toBe(true);
    }
  });

  it("validates the fields before making a key", async () => {
    expect(await generateCsr({ ...BASE, commonName: "  " })).toEqual({ ok: false, error: "Common name (CN) is required." });
    expect(await generateCsr({ ...BASE, country: "USA" })).toEqual({ ok: false, error: "Country must be a two-letter code such as US." });
    expect(await generateCsr({ ...BASE, email: "nope" })).toEqual({ ok: false, error: expect.stringMatching(/^Email must be/) });
    expect(await generateCsr({ ...BASE, commonName: "bad\nname" })).toEqual({ ok: false, error: "Common name contains a control character." });
    expect(await generateCsr({ ...BASE, subjectAltNames: ["bad name!"] })).toEqual({ ok: false, error: expect.stringMatching(/is not a valid DNS name/) });
    expect(await generateCsr({ ...BASE, subjectAltNames: ["münchen.example"] })).toEqual({ ok: false, error: expect.stringMatching(/punycode/) });
  });
});

describe("decodeCsr: ambiguous extension requests", () => {
  const tlv = (tag: number, ...parts: Uint8Array[]): Uint8Array => {
    const body = concatBytes(...parts);
    if (body.length < 0x80) return concatBytes(Uint8Array.of(tag, body.length), body);
    return concatBytes(Uint8Array.of(tag, 0x82, body.length >> 8, body.length & 0xff), body);
  };
  const hex = (text: string): Uint8Array => Uint8Array.from(text.match(/../g) ?? [], (b) => parseInt(b, 16));
  const EXT_REQ_OID = hex("06092a864886f70d01090e");
  // The public key info of a real fixture, so only the attributes differ.
  const spki = children(children(parseDer(pemBlocks(RSA_CSR_PEM)[0].der))[0])[2].raw;
  const extension = (oidHex: string, valueHex: string): Uint8Array => tlv(0x30, hex(oidHex), tlv(0x04, hex(valueHex)));
  const basicConstraints = (): Uint8Array => extension("0603551d13", "3000");
  const keyUsage = (): Uint8Array => extension("0603551d0f", "03020780");
  const attribute = (...values: Uint8Array[]): Uint8Array => tlv(0x30, EXT_REQ_OID, ...values.map((v) => tlv(0x31, v)));

  const requestPem = (...attributes: Uint8Array[]): string => {
    const info = tlv(0x30, hex("020100"), tlv(0x30), spki, tlv(0xa0, ...attributes));
    const algorithm = tlv(0x30, hex("06092a864886f70d01010b"), hex("0500"));
    return toPem(tlv(0x30, info, algorithm, tlv(0x03, hex("00"), new Uint8Array(8))), "CERTIFICATE REQUEST");
  };

  it("still reads a request with exactly one extension request", async () => {
    const result = await decodeCsr(requestPem(attribute(tlv(0x30, basicConstraints(), keyUsage()))));
    if (!result.ok) throw new Error(result.error);
    expect(result.value.requestedExtensions.map((e) => e.name)).toEqual(["Basic Constraints", "Key Usage"]);
  });

  it("rejects more than one extension request attribute", async () => {
    const one = attribute(tlv(0x30, keyUsage()));
    const result = await decodeCsr(requestPem(one, attribute(tlv(0x30, basicConstraints()))));
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/more than one extension request attribute/) });
  });

  it("rejects more than one value in the extension request SET", async () => {
    const result = await decodeCsr(requestPem(tlv(0x30, EXT_REQ_OID, tlv(0x31, tlv(0x30, keyUsage()), tlv(0x30, basicConstraints())))));
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/exactly one value/) });
  });

  it("rejects an extension request with no value", async () => {
    const result = await decodeCsr(requestPem(tlv(0x30, EXT_REQ_OID, tlv(0x31))));
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/exactly one value/) });
  });

  it("rejects a duplicate extension OID", async () => {
    const result = await decodeCsr(requestPem(attribute(tlv(0x30, keyUsage(), keyUsage()))));
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/2\.5\.29\.15 more than once/) });
  });

  it("treats the Microsoft extension request OID as an extension request", async () => {
    const msOid = hex("060a2b060104018237020 10e".replace(" ", ""));
    const msAttribute = tlv(0x30, msOid, tlv(0x31, tlv(0x30, keyUsage())));
    const result = await decodeCsr(requestPem(msAttribute));
    if (!result.ok) throw new Error(result.error);
    expect(result.value.requestedExtensions.map((e) => e.name)).toEqual(["Key Usage"]);
  });

  it("rejects a request that carries both extension request OIDs", async () => {
    const msOid = hex("060a2b060104018237020 10e".replace(" ", ""));
    const msAttribute = tlv(0x30, msOid, tlv(0x31, tlv(0x30, basicConstraints())));
    const result = await decodeCsr(requestPem(attribute(tlv(0x30, keyUsage())), msAttribute));
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/more than one extension request attribute/) });
  });

  it("lists attributes it does not interpret by OID", async () => {
    const challenge = tlv(0x30, hex("06092a864886f70d010907"), tlv(0x31, hex("0c0474657374")));
    const result = await decodeCsr(requestPem(challenge, attribute(tlv(0x30, keyUsage()))));
    if (!result.ok) throw new Error(result.error);
    expect(result.value.otherAttributeOids).toEqual(["1.2.840.113549.1.9.7"]);
  });
});
