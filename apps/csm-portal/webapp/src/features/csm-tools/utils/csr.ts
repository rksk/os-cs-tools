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

import {
  Asn1Error,
  TAG,
  bytesToHex,
  children,
  concatBytes,
  expectTag,
  parseDer,
  readOid,
  readSmallInt,
  sequence,
  toPem,
  type Asn1Node,
} from "@features/csm-tools/utils/asn1";
import {
  derListFromText,
  nameText,
  parseExtensions,
  parseName,
  parsePublicKey,
  signatureAlgorithmName,
  type ExtensionInfo,
  type NameAttribute,
  type PublicKeyInfo,
} from "@features/csm-tools/utils/x509";
import { fail, ok, type ToolResult } from "@features/csm-tools/utils/result";

// ---------------------------------------------------------------- decoding

export interface CsrInfo {
  version: number;
  subject: NameAttribute[];
  subjectText: string;
  publicKey: PublicKeyInfo;
  signatureAlgorithm: string;
  subjectAltNames: string[];
  /** Extensions the request asks the CA to add (key usage, basic constraints, ...). */
  requestedExtensions: ExtensionInfo[];
  /** OIDs of request attributes this tool does not interpret, so nothing in the request is silently dropped. */
  otherAttributeOids: string[];
  /** True or false when the request's own signature could be checked, null when the algorithm is not supported here. */
  signatureValid: boolean | null;
  sha256: string;
}

const EXTENSION_REQUEST = "1.2.840.113549.1.9.14";
/** Microsoft's older OID for the same extension request; a CA may act on either, so both count as one. */
const MS_EXTENSION_REQUEST = "1.3.6.1.4.1.311.2.1.14";

const CSR_SIGNATURES: Record<string, { family: "rsa" | "ec"; hash: "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512" }> = {
  "1.2.840.113549.1.1.5": { family: "rsa", hash: "SHA-1" },
  "1.2.840.113549.1.1.11": { family: "rsa", hash: "SHA-256" },
  "1.2.840.113549.1.1.12": { family: "rsa", hash: "SHA-384" },
  "1.2.840.113549.1.1.13": { family: "rsa", hash: "SHA-512" },
  "1.2.840.10045.4.1": { family: "ec", hash: "SHA-1" },
  "1.2.840.10045.4.3.2": { family: "ec", hash: "SHA-256" },
  "1.2.840.10045.4.3.3": { family: "ec", hash: "SHA-384" },
  "1.2.840.10045.4.3.4": { family: "ec", hash: "SHA-512" },
};

const NAMED_CURVES: Record<string, string> = {
  "1.2.840.10045.3.1.7": "P-256",
  "1.3.132.0.34": "P-384",
  "1.3.132.0.35": "P-521",
};

/** ECDSA signature as DER (SEQUENCE of two INTEGERs) to the fixed-width r||s form Web Crypto expects. */
function ecdsaDerToRaw(der: Uint8Array, size: number): Uint8Array {
  const [r, s] = sequence(parseDer(der), 2, "ECDSA signature");
  const raw = new Uint8Array(size * 2);
  for (const [index, part] of [r, s].entries()) {
    let bytes = expectTag(part, TAG.INTEGER, "ECDSA signature").content;
    while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1);
    if (bytes.length > size) throw new Asn1Error("ECDSA signature value is too large.");
    raw.set(bytes, index * size + (size - bytes.length));
  }
  return raw;
}

async function verifySignature(
  info: Asn1Node,
  spki: Asn1Node,
  algorithmOid: string,
  signature: Uint8Array,
): Promise<boolean | null> {
  const scheme = CSR_SIGNATURES[algorithmOid];
  if (!scheme) return null;
  try {
    const copy = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);
    if (scheme.family === "rsa") {
      const key = await crypto.subtle.importKey("spki", copy(spki.raw), { name: "RSASSA-PKCS1-v1_5", hash: scheme.hash }, false, ["verify"]);
      return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, copy(signature), copy(info.raw));
    }
    const curveOid = readOid(sequence(sequence(spki, 2, "Public key info")[0], 2, "Key algorithm")[1]);
    const namedCurve = NAMED_CURVES[curveOid];
    if (!namedCurve) return null;
    const size = Math.ceil(Number(namedCurve.slice(2)) / 8);
    const key = await crypto.subtle.importKey("spki", copy(spki.raw), { name: "ECDSA", namedCurve }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: scheme.hash }, key, copy(ecdsaDerToRaw(signature, size)), copy(info.raw));
  } catch {
    return false;
  }
}

export function parseCsrDer(der: Uint8Array): Omit<CsrInfo, "signatureValid" | "sha256"> & {
  verifyParts: { info: Asn1Node; spki: Asn1Node; algorithmOid: string; signature: Uint8Array };
} {
  const [info, algorithm, signatureNode] = sequence(parseDer(der), 3, "Certificate request");
  const fields = sequence(info, 3, "Request body");
  const version = readSmallInt(fields[0]) + 1;
  const subject = parseName(fields[1]);
  const publicKey = parsePublicKey(fields[2]);
  const algorithmOid = readOid(sequence(algorithm, 1, "Signature algorithm")[0]);

  let requestedExtensions: ExtensionInfo[] = [];
  const otherAttributeOids: string[] = [];
  const attributes = fields[3];
  if (attributes && attributes.cls === 2 && attributes.tagNumber === 0) {
    let seen = 0;
    for (const attribute of children(attributes)) {
      const [oidNode, values] = sequence(attribute, 2, "Request attribute");
      const attributeOid = readOid(oidNode);
      if (attributeOid !== EXTENSION_REQUEST && attributeOid !== MS_EXTENSION_REQUEST) {
        otherAttributeOids.push(attributeOid);
        continue;
      }
      // A CA could act on a different one than the one shown here, so anything ambiguous is refused.
      seen++;
      if (seen > 1) throw new Asn1Error("The request has more than one extension request attribute, which is ambiguous.");
      const valueList = children(values);
      if (valueList.length !== 1) throw new Asn1Error("The extension request attribute must hold exactly one value.");
      requestedExtensions = parseExtensions(valueList[0]);
      const oids = new Set<string>();
      for (const extension of requestedExtensions) {
        if (oids.has(extension.oid)) throw new Asn1Error(`The request lists the extension ${extension.oid} more than once.`);
        oids.add(extension.oid);
      }
    }
  }
  expectTag(signatureNode, TAG.BIT_STRING, "Signature");
  return {
    version,
    subject,
    subjectText: nameText(subject),
    publicKey,
    signatureAlgorithm: signatureAlgorithmName(algorithmOid),
    subjectAltNames: requestedExtensions.find((e) => e.oid === "2.5.29.17")?.details ?? [],
    requestedExtensions,
    otherAttributeOids,
    verifyParts: { info, spki: fields[2], algorithmOid, signature: signatureNode.content.subarray(1) },
  };
}

const CSR_LABELS: ReadonlySet<string> = new Set(["CERTIFICATE REQUEST", "NEW CERTIFICATE REQUEST"]);

/** Decodes a PEM or Base64 DER PKCS#10 request, and checks its own signature. */
export async function decodeCsr(text: string): Promise<ToolResult<CsrInfo>> {
  const list = derListFromText(text, CSR_LABELS, "certificate request");
  if (!list.ok) return list;
  const der = list.value[0];
  try {
    const { verifyParts, ...parsed } = parseCsrDer(der);
    const signatureValid = await verifySignature(verifyParts.info, verifyParts.spki, verifyParts.algorithmOid, verifyParts.signature);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(der)));
    return ok({ ...parsed, signatureValid, sha256: bytesToHex(digest, ":").toUpperCase() });
  } catch (error) {
    return fail(`Could not read the request: ${error instanceof Error ? error.message : "invalid data"}`);
  }
}

// -------------------------------------------------------------- generating

function lengthBytes(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
  return [0x80 | bytes.length, ...bytes];
}

function tlv(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const body = concatBytes(...parts);
  return concatBytes(new Uint8Array([tag, ...lengthBytes(body.length)]), body);
}

const seq = (...parts: Uint8Array[]): Uint8Array => tlv(0x30, ...parts);
const set = (...parts: Uint8Array[]): Uint8Array => tlv(0x31, ...parts);

function oid(value: string): Uint8Array {
  const parts = value.split(".").map(Number);
  const bytes: number[] = [parts[0] * 40 + parts[1]];
  for (const part of parts.slice(2)) {
    const chunk: number[] = [part & 0x7f];
    for (let n = Math.floor(part / 128); n > 0; n = Math.floor(n / 128)) chunk.unshift((n & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(TAG.OID, new Uint8Array(bytes));
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

const ATTRIBUTE_OIDS = {
  C: "2.5.4.6",
  ST: "2.5.4.8",
  L: "2.5.4.7",
  O: "2.5.4.10",
  OU: "2.5.4.11",
  CN: "2.5.4.3",
  email: "1.2.840.113549.1.9.1",
} as const;

export type CsrKey = "rsa-2048" | "rsa-3072" | "rsa-4096" | "ec-p256" | "ec-p384" | "ec-p521";
export type CsrHash = "SHA-256" | "SHA-384" | "SHA-512";

export const CSR_KEY_OPTIONS: ReadonlyArray<{ value: CsrKey; label: string }> = [
  { value: "rsa-2048", label: "RSA 2048" },
  { value: "rsa-3072", label: "RSA 3072" },
  { value: "rsa-4096", label: "RSA 4096 (slow to generate)" },
  { value: "ec-p256", label: "EC P-256" },
  { value: "ec-p384", label: "EC P-384" },
  { value: "ec-p521", label: "EC P-521" },
];

export interface CsrOptions {
  commonName: string;
  organization: string;
  organizationalUnit: string;
  locality: string;
  state: string;
  country: string;
  email: string;
  /** Subject alternative names: DNS names, IP addresses, e-mail addresses or URIs. */
  subjectAltNames: string[];
  key: CsrKey;
  hash: CsrHash;
}

function parseIpv4(text: string): Uint8Array | null {
  const parts = text.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) return null;
  return Uint8Array.from(parts, Number);
}

function parseIpv6(text: string): Uint8Array | null {
  if (!/^[0-9a-fA-F:]+$/.test(text) || (text.match(/::/g) ?? []).length > 1) return null;
  const [head, tail] = text.split("::");
  const side = (part: string | undefined): string[] | null => {
    if (part === undefined || part === "") return [];
    const groups = part.split(":");
    return groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g)) ? groups : null;
  };
  const left = side(head);
  const right = side(tail);
  if (!left || !right) return null;
  const compressed = text.includes("::");
  if (compressed ? left.length + right.length > 7 : left.length !== 8) return null;
  const groups = compressed ? [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right] : left;
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    const value = parseInt(g, 16);
    out[i * 2] = value >> 8;
    out[i * 2 + 1] = value & 0xff;
  });
  return out;
}

function generalName(entry: string): Uint8Array | string {
  const ipv4 = parseIpv4(entry);
  if (ipv4) return tlv(0x87, ipv4);
  const ipv6 = entry.includes(":") ? parseIpv6(entry) : null;
  if (ipv6) return tlv(0x87, ipv6);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(entry)) return /^[\x21-\x7e]+$/.test(entry) ? tlv(0x86, ascii(entry)) : `"${entry}" is not a valid URI.`;
  if (entry.includes("@")) return /^[^\s@]+@[^\s@]+$/.test(entry) && /^[\x21-\x7e]+$/.test(entry) ? tlv(0x81, ascii(entry)) : `"${entry}" is not a valid e-mail address.`;
  if (!/^(\*\.)?[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?)*$/.test(entry)) {
    return `"${entry}" is not a valid DNS name, IP address, e-mail address or URI (use punycode for non-ASCII names).`;
  }
  return tlv(0x82, ascii(entry));
}

function buildSubject(options: CsrOptions): Uint8Array | string {
  const fields: Array<[keyof typeof ATTRIBUTE_OIDS, string, string]> = [
    ["C", options.country, "Country"],
    ["ST", options.state, "State"],
    ["L", options.locality, "Locality"],
    ["O", options.organization, "Organization"],
    ["OU", options.organizationalUnit, "Organizational unit"],
    ["CN", options.commonName, "Common name"],
    ["email", options.email, "Email"],
  ];
  const rdns: Uint8Array[] = [];
  for (const [key, raw, label] of fields) {
    const value = raw.trim();
    if (!value) continue;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(value)) return `${label} contains a control character.`;
    let encoded: Uint8Array;
    if (key === "C") {
      if (!/^[A-Za-z]{2}$/.test(value)) return "Country must be a two-letter code such as US.";
      encoded = tlv(TAG.PRINTABLE_STRING, ascii(value.toUpperCase()));
    } else if (key === "email") {
      if (!/^[^\s@]+@[^\s@]+$/.test(value) || !/^[\x21-\x7e]+$/.test(value)) return "Email must be a plain ASCII address such as jane.doe@example.com.";
      encoded = tlv(TAG.IA5_STRING, ascii(value));
    } else {
      encoded = tlv(TAG.UTF8_STRING, new TextEncoder().encode(value));
    }
    rdns.push(set(seq(oid(ATTRIBUTE_OIDS[key]), encoded)));
  }
  return seq(...rdns);
}

function ecdsaRawToDer(raw: Uint8Array): Uint8Array {
  const half = raw.length / 2;
  const integer = (bytes: Uint8Array): Uint8Array => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    const trimmed = bytes.subarray(i);
    return tlv(TAG.INTEGER, trimmed[0] & 0x80 ? concatBytes(new Uint8Array([0]), trimmed) : trimmed);
  };
  return seq(integer(raw.subarray(0, half)), integer(raw.subarray(half)));
}

const RSA_SIGNATURE_OIDS: Record<CsrHash, string> = {
  "SHA-256": "1.2.840.113549.1.1.11",
  "SHA-384": "1.2.840.113549.1.1.12",
  "SHA-512": "1.2.840.113549.1.1.13",
};
const EC_SIGNATURE_OIDS: Record<CsrHash, string> = {
  "SHA-256": "1.2.840.10045.4.3.2",
  "SHA-384": "1.2.840.10045.4.3.3",
  "SHA-512": "1.2.840.10045.4.3.4",
};

export interface GeneratedCsr {
  csrPem: string;
  /** PKCS#8 private key. Exists only in memory and on screen; the caller must not store it. */
  privateKeyPem: string;
}

/**
 * Generates a key pair with Web Crypto and a PKCS#10 request signed by it. The
 * private key is returned to the caller and kept nowhere else: no storage, no
 * network, no logging.
 */
export async function generateCsr(options: CsrOptions): Promise<ToolResult<GeneratedCsr>> {
  if (!options.commonName.trim()) return fail("Common name (CN) is required.");
  const subject = buildSubject(options);
  if (typeof subject === "string") return fail(subject);

  const names: Uint8Array[] = [];
  for (const entry of options.subjectAltNames.map((s) => s.trim()).filter(Boolean)) {
    const name = generalName(entry);
    if (typeof name === "string") return fail(name);
    names.push(name);
  }

  const isEc = options.key.startsWith("ec");
  let publicKey: CryptoKey;
  let privateKey: CryptoKey;
  try {
    const pair = isEc
      ? await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: { "ec-p256": "P-256", "ec-p384": "P-384", "ec-p521": "P-521" }[options.key as "ec-p256"] }, true, ["sign", "verify"])
      : await crypto.subtle.generateKey(
          { name: "RSASSA-PKCS1-v1_5", modulusLength: Number(options.key.slice(4)), publicExponent: new Uint8Array([1, 0, 1]), hash: options.hash },
          true,
          ["sign", "verify"],
        );
    publicKey = pair.publicKey;
    privateKey = pair.privateKey;
  } catch {
    return fail("This browser could not generate the key.");
  }

  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey));

  const extensionRequest = names.length
    ? seq(oid(EXTENSION_REQUEST), set(seq(seq(oid("2.5.29.17"), tlv(TAG.OCTET_STRING, seq(...names))))))
    : null;
  const requestInfo = seq(tlv(TAG.INTEGER, new Uint8Array([0])), subject, spki, tlv(0xa0, ...(extensionRequest ? [extensionRequest] : [])));

  const signed = new Uint8Array(
    await crypto.subtle.sign(isEc ? { name: "ECDSA", hash: options.hash } : "RSASSA-PKCS1-v1_5", privateKey, new Uint8Array(requestInfo)),
  );
  const signature = isEc ? ecdsaRawToDer(signed) : signed;
  const algorithm = isEc
    ? seq(oid(EC_SIGNATURE_OIDS[options.hash]))
    : seq(oid(RSA_SIGNATURE_OIDS[options.hash]), tlv(TAG.NULL));
  const request = seq(requestInfo, algorithm, tlv(TAG.BIT_STRING, new Uint8Array([0]), signature));

  return ok({ csrPem: toPem(request, "CERTIFICATE REQUEST"), privateKeyPem: toPem(pkcs8, "PRIVATE KEY") });
}
