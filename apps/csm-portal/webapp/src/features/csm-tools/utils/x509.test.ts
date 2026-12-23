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
import { Asn1Error, MAX_INTEGER_BYTES, base64ToBytes, bytesToHex, parseDer, pemBlocks, readBigInt, readSmallInt, toPem, type Asn1Node } from "./asn1";
import { certificateStatus, decodeCertificates, parseCertificate, parseExtensions, unreadableExtensions } from "./x509";
import { EC_CA_CERT_PEM, EXPIRED_CERT_PEM, RSA_CERT_PEM, RSA_CSR_PEM } from "./testFixtures";

describe("asn1", () => {
  it("round-trips PEM and rejects bad structure", () => {
    const [block] = pemBlocks(RSA_CERT_PEM);
    expect(block.label).toBe("CERTIFICATE");
    expect(toPem(block.der, "CERTIFICATE")).toBe(RSA_CERT_PEM);
    expect(() => parseDer(block.der.subarray(0, 100))).toThrow(/Truncated/);
    expect(() => parseDer(new Uint8Array([0x30, 0x80, 0x00, 0x00]))).toThrow(/indefinite/);
    expect(() => parseDer(new Uint8Array([0x30, 0x00, 0x00]))).toThrow(/after the end/);
  });

  it("accepts only strict Base64", () => {
    expect(base64ToBytes("AQID")).toEqual(new Uint8Array([1, 2, 3]));
    expect(base64ToBytes("not base64!")).toBeNull();
    expect(base64ToBytes("")).toBeNull();
  });
});

describe("parseCertificate", () => {
  it("reads an RSA certificate with extensions", () => {
    const [block] = pemBlocks(RSA_CERT_PEM);
    const cert = parseCertificate(block.der);
    expect(cert.version).toBe(3);
    expect(cert.serialHex).toBe("27:0d:46:5d:fc:74:0e:82:16:34:ed:0a:c4:a8:34:9d:ed:ed:03:db");
    expect(cert.subjectText).toBe(
      "C=US, ST=Example State, L=Example City, O=Example Org, OU=Example Unit, CN=example.test, emailAddress=jane.doe@example.com",
    );
    expect(cert.selfSigned).toBe(true);
    expect(cert.notBefore.toISOString()).toBe("2026-12-23T09:54:38.000Z");
    expect(cert.notAfter.toISOString()).toBe("2126-11-29T09:54:38.000Z");
    expect(cert.signatureAlgorithm).toBe("SHA-256 with RSA");
    expect(cert.publicKey).toEqual({ algorithm: "RSA", sizeBits: 2048 });
    expect(cert.subjectAltNames).toEqual([
      "DNS:example.test",
      "DNS:www.example.test",
      "IP:192.0.2.10",
      "email:jane.doe@example.com",
      "URI:https://example.test/id",
    ]);
    expect(cert.keyUsage).toEqual(["Digital Signature", "Key Encipherment"]);
    expect(cert.extendedKeyUsage).toEqual(["TLS Server Authentication", "TLS Client Authentication"]);
    expect(cert.basicConstraints).toEqual({ ca: false, pathLength: undefined });
    expect(cert.extensions.find((e) => e.name === "Basic Constraints")?.critical).toBe(true);
    expect(cert.extensions.find((e) => e.name === "Subject Key Identifier")?.details).toEqual([
      "c7:39:f9:f0:1c:c1:b8:8d:ba:45:fa:57:d3:2f:da:c0:3d:85:da:f6",
    ]);
  });

  it("reads an EC CA certificate with a path length", () => {
    const [block] = pemBlocks(EC_CA_CERT_PEM);
    const cert = parseCertificate(block.der);
    expect(cert.publicKey).toEqual({ algorithm: "EC", curve: "P-256 (prime256v1)", sizeBits: 256 });
    expect(cert.signatureAlgorithm).toBe("ECDSA with SHA-256");
    expect(cert.basicConstraints).toEqual({ ca: true, pathLength: 0 });
    expect(cert.keyUsage).toEqual(["Certificate Sign", "CRL Sign"]);
    expect(cert.subjectAltNames).toEqual([]);
  });

  it("works out valid, expired and not-yet-valid from the clock it is given", () => {
    const [block] = pemBlocks(EXPIRED_CERT_PEM);
    const cert = parseCertificate(block.der);
    expect(certificateStatus(cert, new Date("2026-12-23T00:00:00Z"))).toBe("expired");
    expect(certificateStatus(cert, new Date("2020-01-01T12:00:00Z"))).toBe("valid");
    expect(certificateStatus(cert, new Date("2019-12-31T00:00:00Z"))).toBe("not-yet-valid");
  });
});

describe("decodeCertificates", () => {
  it("adds SHA-1 and SHA-256 fingerprints that match openssl", async () => {
    const result = await decodeCertificates(RSA_CERT_PEM);
    if (!result.ok) throw new Error(result.error);
    expect(result.value).toHaveLength(1);
    expect(result.value[0].sha1).toBe("29:DB:C2:6F:BD:EE:79:E6:7E:E7:BE:32:5C:DB:3E:E7:A4:CD:91:AD");
    expect(result.value[0].sha256).toBe(
      "81:0F:D2:B2:40:3D:03:06:3B:EE:43:97:81:B8:7E:8F:61:C8:A4:06:3D:B7:6D:E6:0B:31:0C:14:92:0B:EA:4C",
    );
  });

  it("reads every certificate of a bundle, Base64 DER text, and raw DER bytes", async () => {
    const bundle = await decodeCertificates(`${RSA_CERT_PEM}\n\n${EC_CA_CERT_PEM}\n`);
    expect(bundle.ok && bundle.value.map((c) => c.info.publicKey.algorithm)).toEqual(["RSA", "EC"]);
    const body = RSA_CERT_PEM.split("\n").slice(1, -1).join("");
    const fromBase64 = await decodeCertificates(body);
    expect(fromBase64.ok && fromBase64.value[0].info.subject[5].value).toBe("example.test");
    const der = pemBlocks(RSA_CERT_PEM)[0].der;
    const fromBytes = await decodeCertificates(der);
    expect(fromBytes.ok && fromBytes.value[0].sha1).toBe("29:DB:C2:6F:BD:EE:79:E6:7E:E7:BE:32:5C:DB:3E:E7:A4:CD:91:AD");
    const fromPemBytes = await decodeCertificates(new TextEncoder().encode(RSA_CERT_PEM));
    expect(fromPemBytes.ok).toBe(true);
  });

  it("refuses a private key without reading it, and says what is wrong with other input", async () => {
    const key = await decodeCertificates("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----");
    expect(key).toEqual({ ok: false, error: expect.stringMatching(/private key/) });
    const csr = await decodeCertificates(RSA_CSR_PEM);
    expect(csr).toEqual({ ok: false, error: expect.stringMatching(/certificate request/) });
    expect(await decodeCertificates("***")).toEqual({ ok: false, error: expect.stringMatching(/Invalid Base64/) });
    const garbage = await decodeCertificates("AQIDBA==");
    expect(garbage.ok).toBe(false);
    const truncated = await decodeCertificates(RSA_CERT_PEM.split("\n").slice(0, 8).join("\n") + "\n-----END CERTIFICATE-----");
    expect(truncated.ok).toBe(false);
  });
});

describe("asn1 integers", () => {
  const integer = (content: number[] | Uint8Array): Asn1Node => {
    const body = Uint8Array.from(content);
    const length = body.length < 0x80 ? [body.length] : [0x83, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff];
    return parseDer(Uint8Array.from([0x02, ...length, ...body]));
  };

  it("reads small and big non-negative integers, ignoring a sign byte", () => {
    expect(readSmallInt(integer([0]))).toBe(0);
    expect(readSmallInt(integer([0x00, 0xff]))).toBe(255);
    expect(readSmallInt(integer([0x01, 0x00, 0x00]))).toBe(65536);
    expect(readBigInt(integer([0x00, 0x80, 0x01]))).toBe(0x8001n);
    expect(readSmallInt(integer([0, 0, 0, 0, 0, 0, 0, 0, 0, 5]))).toBe(5);
  });

  it("rejects an empty INTEGER", () => {
    expect(() => readSmallInt(integer([]))).toThrow(/Empty integer/);
    expect(() => readBigInt(integer([]))).toThrow(/Empty integer/);
  });

  it("rejects a negative INTEGER", () => {
    expect(() => readSmallInt(integer([0xff]))).toThrow(/Negative/);
    expect(() => readBigInt(integer([0x80, 0x00]))).toThrow(/Negative/);
  });

  it("rejects an oversized small integer by length, before converting it", () => {
    const big = new Uint8Array(1_000_000).fill(0x7f);
    const huge = integer(big);
    // The length is rejected up front: nothing is accumulated byte by byte first.
    expect(() => readSmallInt(huge)).toThrow(Asn1Error);
    expect(() => readSmallInt(huge)).toThrow(/too large/);
    expect(() => readSmallInt(integer([0x20, 0, 0, 0, 0, 0, 0, 0]))).toThrow(/too large/);
    expect(() => readSmallInt(integer([0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))).toThrow(/too large/);
    expect(readSmallInt(integer([0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("caps the big integer length but allows RSA-sized values", () => {
    expect(() => readBigInt(integer(new Uint8Array(MAX_INTEGER_BYTES + 1).fill(1)))).toThrow(/too large/);
    expect(readBigInt(integer(new Uint8Array(512).fill(0xff).fill(0, 0, 1)))).toBeGreaterThan(0n);
    expect(readBigInt(integer([0x00, ...new Uint8Array(MAX_INTEGER_BYTES - 1).fill(0xff)]))).toBeGreaterThan(0n);
  });
});

describe("unreadable extensions", () => {
  const hexOf = (der: Uint8Array): string => bytesToHex(der);
  const fromHex = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
  const mutated = (from: string, to: string): Uint8Array => {
    const hex = hexOf(pemBlocks(RSA_CERT_PEM)[0].der);
    expect(hex).toContain(from);
    return fromHex(hex.replace(from, to));
  };

  it("marks an undecodable Basic Constraints as unknown, never as not-a-CA", () => {
    const cert = parseCertificate(mutated("551d130101ff04023000", "551d130101ff04023001"));
    expect(cert.basicConstraints).toEqual({ ca: null, unreadable: true });
    const extension = cert.extensions.find((e) => e.oid === "2.5.29.19");
    expect(extension?.unreadable).toBe(true);
    expect(extension?.details).toEqual([]);
    expect(unreadableExtensions(cert.extensions).map((e) => e.name)).toEqual(["Basic Constraints"]);
  });

  it("keeps SAN, Key Usage and EKU that fail to decode listed and flagged", () => {
    const cert = parseCertificate(mutated("551d1104573055", "551d1104570455"));
    expect(cert.subjectAltNames).toEqual([]);
    expect(cert.extensions.find((e) => e.oid === "2.5.29.17")?.unreadable).toBe(true);

    const ku = parseCertificate(mutated("551d0f0101ff0404030205a0", "551d0f0101ff0404040205a0"));
    expect(ku.keyUsage).toEqual([]);
    expect(ku.extensions.find((e) => e.oid === "2.5.29.15")?.unreadable).toBe(true);

    const eku = parseCertificate(mutated("551d2504163014", "551d2504160414"));
    expect(eku.extendedKeyUsage).toEqual([]);
    expect(eku.extensions.find((e) => e.oid === "2.5.29.37")?.unreadable).toBe(true);
  });

  it("does not flag readable extensions", () => {
    const cert = parseCertificate(pemBlocks(RSA_CERT_PEM)[0].der);
    expect(unreadableExtensions(cert.extensions)).toEqual([]);
    expect(cert.basicConstraints).toEqual({ ca: false, pathLength: undefined });
  });

  it("flags a broken extension in a bare extension list", () => {
    // SEQUENCE { SEQUENCE { OID 2.5.29.19, OCTET STRING { 30 05 01 } } }
    const list = parseDer(fromHex("300c300a0603551d130403300501"));
    expect(parseExtensions(list)[0].unreadable).toBe(true);
  });
});
