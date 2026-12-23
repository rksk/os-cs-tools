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
  attributeName,
  base64ToBytes,
  bytesToHex,
  children,
  expectTag,
  parseDer,
  pemBlocks,
  readOid,
  readSmallInt,
  readString,
  sequence,
  type Asn1Node,
} from "@features/csm-tools/utils/asn1";
import { fail, ok, type ToolResult } from "@features/csm-tools/utils/result";

export interface NameAttribute {
  oid: string;
  /** CN, O, OU ... or the dotted OID when there is no short name. */
  name: string;
  value: string;
}

export interface PublicKeyInfo {
  algorithm: string;
  /** Named curve for an EC key. */
  curve?: string;
  /** RSA modulus length, or the curve size for an EC key. */
  sizeBits?: number;
}

export interface ExtensionInfo {
  oid: string;
  name: string;
  critical: boolean;
  /** Decoded lines when the extension is one this tool understands. */
  details: string[];
  /** True when the extension's value could not be decoded: its details are then unknown, not empty. */
  unreadable?: boolean;
}

export interface CertificateInfo {
  version: number;
  serialHex: string;
  subject: NameAttribute[];
  issuer: NameAttribute[];
  subjectText: string;
  issuerText: string;
  notBefore: Date;
  notAfter: Date;
  signatureAlgorithm: string;
  publicKey: PublicKeyInfo;
  selfSigned: boolean;
  subjectAltNames: string[];
  keyUsage: string[];
  extendedKeyUsage: string[];
  /**
   * Null when the certificate has no Basic Constraints extension. When the extension is present but
   * could not be decoded, `unreadable` is true and `ca` is null: it is not reported as "not a CA".
   */
  basicConstraints: { ca: boolean | null; pathLength?: number; unreadable?: boolean } | null;
  extensions: ExtensionInfo[];
}

export type CertificateStatus = "valid" | "expired" | "not-yet-valid";

const SIGNATURE_ALGORITHMS: Record<string, string> = {
  "1.2.840.113549.1.1.4": "MD5 with RSA",
  "1.2.840.113549.1.1.5": "SHA-1 with RSA",
  "1.2.840.113549.1.1.11": "SHA-256 with RSA",
  "1.2.840.113549.1.1.12": "SHA-384 with RSA",
  "1.2.840.113549.1.1.13": "SHA-512 with RSA",
  "1.2.840.113549.1.1.10": "RSASSA-PSS",
  "1.2.840.10045.4.1": "ECDSA with SHA-1",
  "1.2.840.10045.4.3.2": "ECDSA with SHA-256",
  "1.2.840.10045.4.3.3": "ECDSA with SHA-384",
  "1.2.840.10045.4.3.4": "ECDSA with SHA-512",
  "1.3.101.112": "Ed25519",
  "1.3.101.113": "Ed448",
  "1.2.840.10040.4.3": "DSA with SHA-1",
};

const KEY_ALGORITHMS: Record<string, string> = {
  "1.2.840.113549.1.1.1": "RSA",
  "1.2.840.113549.1.1.10": "RSASSA-PSS",
  "1.2.840.10045.2.1": "EC",
  "1.2.840.10040.4.1": "DSA",
  "1.3.101.110": "X25519",
  "1.3.101.111": "X448",
  "1.3.101.112": "Ed25519",
  "1.3.101.113": "Ed448",
};

const CURVES: Record<string, { name: string; bits: number }> = {
  "1.2.840.10045.3.1.7": { name: "P-256 (prime256v1)", bits: 256 },
  "1.3.132.0.34": { name: "P-384 (secp384r1)", bits: 384 },
  "1.3.132.0.35": { name: "P-521 (secp521r1)", bits: 521 },
  "1.3.132.0.10": { name: "secp256k1", bits: 256 },
  "1.3.36.3.3.2.8.1.1.7": { name: "brainpoolP256r1", bits: 256 },
  "1.3.36.3.3.2.8.1.1.11": { name: "brainpoolP384r1", bits: 384 },
  "1.3.36.3.3.2.8.1.1.13": { name: "brainpoolP512r1", bits: 512 },
};

const EXTENSION_NAMES: Record<string, string> = {
  "2.5.29.9": "Subject Directory Attributes",
  "2.5.29.14": "Subject Key Identifier",
  "2.5.29.15": "Key Usage",
  "2.5.29.17": "Subject Alternative Name",
  "2.5.29.18": "Issuer Alternative Name",
  "2.5.29.19": "Basic Constraints",
  "2.5.29.30": "Name Constraints",
  "2.5.29.31": "CRL Distribution Points",
  "2.5.29.32": "Certificate Policies",
  "2.5.29.35": "Authority Key Identifier",
  "2.5.29.37": "Extended Key Usage",
  "1.3.6.1.5.5.7.1.1": "Authority Information Access",
  "1.3.6.1.4.1.11129.2.4.2": "Signed Certificate Timestamps",
};

const EKU_NAMES: Record<string, string> = {
  "2.5.29.37.0": "Any Extended Key Usage",
  "1.3.6.1.5.5.7.3.1": "TLS Server Authentication",
  "1.3.6.1.5.5.7.3.2": "TLS Client Authentication",
  "1.3.6.1.5.5.7.3.3": "Code Signing",
  "1.3.6.1.5.5.7.3.4": "Email Protection",
  "1.3.6.1.5.5.7.3.8": "Time Stamping",
  "1.3.6.1.5.5.7.3.9": "OCSP Signing",
};

const KEY_USAGE_NAMES = [
  "Digital Signature",
  "Non Repudiation",
  "Key Encipherment",
  "Data Encipherment",
  "Key Agreement",
  "Certificate Sign",
  "CRL Sign",
  "Encipher Only",
  "Decipher Only",
];

export function signatureAlgorithmName(oid: string): string {
  return SIGNATURE_ALGORITHMS[oid] ?? oid;
}

/** A distinguished name as attributes in order, RDN by RDN. */
export function parseName(node: Asn1Node): NameAttribute[] {
  const out: NameAttribute[] = [];
  for (const rdn of sequence(node, 0, "Name")) {
    for (const atv of sequence(rdn, 1, "Name attribute")) {
      const [oidNode, valueNode] = sequence(atv, 2, "Name attribute");
      const oid = readOid(oidNode);
      out.push({ oid, name: attributeName(oid), value: readString(valueNode) });
    }
  }
  return out;
}

/** "CN=example.test, O=Example Org": most specific first is how most tools print it, so the order is kept as stored. */
export function nameText(attributes: NameAttribute[]): string {
  return attributes.map((a) => `${a.name}=${a.value}`).join(", ");
}

export function parseTime(node: Asn1Node): Date {
  const text = new TextDecoder().decode(node.content);
  let match: RegExpMatchArray | null;
  let year: number;
  if (node.tag === TAG.UTC_TIME) {
    match = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(text);
    if (!match) throw new Asn1Error("Invalid UTCTime.");
    year = Number(match[1]) < 50 ? 2000 + Number(match[1]) : 1900 + Number(match[1]);
  } else if (node.tag === TAG.GENERALIZED_TIME) {
    match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text);
    if (!match) throw new Asn1Error("Invalid GeneralizedTime.");
    year = Number(match[1]);
  } else {
    throw new Asn1Error("Expected a time value.");
  }
  const [, , month, day, hour, minute, second] = match;
  return new Date(Date.UTC(year, Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second ?? 0)));
}

/** Algorithm, curve and size of a SubjectPublicKeyInfo. */
export function parsePublicKey(spki: Asn1Node): PublicKeyInfo {
  const [algorithmId, keyBits] = sequence(spki, 2, "Public key info");
  const [oidNode, parameters] = sequence(algorithmId, 1, "Public key algorithm");
  const oid = readOid(oidNode);
  const info: PublicKeyInfo = { algorithm: KEY_ALGORITHMS[oid] ?? oid };
  expectTag(keyBits, TAG.BIT_STRING, "Public key");
  const key = keyBits.content.subarray(1);
  if (oid === "1.2.840.113549.1.1.1") {
    const [modulus] = sequence(parseDer(key), 2, "RSA public key");
    let bytes = modulus.content;
    while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1);
    // Bits in the modulus: whole bytes minus the unused high bits of the first.
    info.sizeBits = (bytes.length - 1) * 8 + (32 - Math.clz32(bytes[0]));
  } else if (oid === "1.2.840.10045.2.1" && parameters?.tag === TAG.OID) {
    const curveOid = readOid(parameters);
    const curve = CURVES[curveOid];
    info.curve = curve?.name ?? curveOid;
    info.sizeBits = curve?.bits;
  } else if (oid === "1.3.101.112" || oid === "1.3.101.110") {
    info.sizeBits = 256;
  } else if (oid === "1.3.101.113") {
    info.sizeBits = 456;
  } else if (oid === "1.2.840.10040.4.1" && parameters?.constructed) {
    const [p] = sequence(parameters, 1, "DSA parameters");
    let bytes = p.content;
    while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1);
    info.sizeBits = (bytes.length - 1) * 8 + (32 - Math.clz32(bytes[0]));
  }
  return info;
}

function ipText(bytes: Uint8Array): string {
  if (bytes.length === 4) return Array.from(bytes).join(".");
  if (bytes.length === 16) {
    const groups: string[] = [];
    for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
    return groups.join(":");
  }
  if (bytes.length === 8 || bytes.length === 32) {
    const half = bytes.length / 2;
    return `${ipText(bytes.subarray(0, half))}/${ipText(bytes.subarray(half))}`;
  }
  return bytesToHex(bytes, ":");
}

/** GeneralNames, as "DNS:...", "IP:...", "email:...", "URI:..." lines. */
function generalNames(node: Asn1Node): string[] {
  const out: string[] = [];
  const text = (n: Asn1Node): string => new TextDecoder().decode(n.content);
  for (const name of sequence(node, 0, "General names")) {
    if (name.cls !== 2) throw new Asn1Error("Unexpected general name type.");
    switch (name.tagNumber) {
      case 1:
        out.push(`email:${text(name)}`);
        break;
      case 2:
        out.push(`DNS:${text(name)}`);
        break;
      case 4:
        out.push(`DirName:${nameText(parseName(children(name)[0]))}`);
        break;
      case 6:
        out.push(`URI:${text(name)}`);
        break;
      case 7:
        out.push(`IP:${ipText(name.content)}`);
        break;
      case 8:
        out.push(`RegisteredID:${readOid(name.constructed ? children(name)[0] : { ...name, tag: TAG.OID })}`);
        break;
      default:
        out.push(`otherName (type ${name.tagNumber})`);
    }
  }
  return out;
}

function keyUsageNames(bitString: Asn1Node): string[] {
  expectTag(bitString, TAG.BIT_STRING, "Key usage");
  const bits = bitString.content.subarray(1);
  const out: string[] = [];
  KEY_USAGE_NAMES.forEach((name, index) => {
    const byte = bits[Math.floor(index / 8)] ?? 0;
    if (byte & (0x80 >> index % 8)) out.push(name);
  });
  return out;
}

function distributionPointUris(value: Asn1Node): string[] {
  const out: string[] = [];
  for (const point of sequence(value, 0, "CRL distribution points")) {
    for (const field of children(point)) {
      // [0] DistributionPointName -> [0] fullName (GeneralNames, implicit)
      if (field.cls === 2 && field.tagNumber === 0) {
        for (const inner of children(field)) {
          if (inner.cls === 2 && inner.tagNumber === 0) {
            for (const name of children(inner)) {
              if (name.cls === 2 && name.tagNumber === 6) out.push(`URI:${new TextDecoder().decode(name.content)}`);
            }
          }
        }
      }
    }
  }
  return out;
}

const ACCESS_METHODS: Record<string, string> = {
  "1.3.6.1.5.5.7.48.1": "OCSP",
  "1.3.6.1.5.5.7.48.2": "CA Issuers",
};

/** Extensions in a certificate's or request's extension list. Unknown ones are listed by OID with no details. */
export function parseExtensions(list: Asn1Node): ExtensionInfo[] {
  const out: ExtensionInfo[] = [];
  for (const extension of sequence(list, 0, "Extensions")) {
    const parts = sequence(extension, 2, "Extension");
    const oid = readOid(parts[0]);
    let critical = false;
    let valueNode = parts[1];
    if (valueNode.tag === TAG.BOOLEAN) {
      critical = valueNode.content[0] !== 0;
      valueNode = parts[2];
    }
    if (!valueNode) throw new Asn1Error("Extension has no value.");
    const info: ExtensionInfo = { oid, name: EXTENSION_NAMES[oid] ?? oid, critical, details: [] };
    try {
      const value = parseDer(expectTag(valueNode, TAG.OCTET_STRING, "Extension value").content);
      switch (oid) {
        case "2.5.29.17":
        case "2.5.29.18":
          info.details = generalNames(value);
          break;
        case "2.5.29.15":
          info.details = keyUsageNames(value);
          break;
        case "2.5.29.37":
          info.details = children(value).map((n) => {
            const eku = readOid(n);
            return EKU_NAMES[eku] ?? eku;
          });
          break;
        case "2.5.29.19": {
          const fields = children(value);
          let ca = false;
          let pathLength: number | undefined;
          for (const field of fields) {
            if (field.tag === TAG.BOOLEAN) ca = field.content[0] !== 0;
            else if (field.tag === TAG.INTEGER) pathLength = readSmallInt(field);
          }
          info.details = [`CA: ${ca ? "yes" : "no"}`, ...(pathLength !== undefined ? [`Path length: ${pathLength}`] : [])];
          break;
        }
        case "2.5.29.14":
          info.details = [bytesToHex(expectTag(value, TAG.OCTET_STRING, "Key identifier").content, ":")];
          break;
        case "2.5.29.35": {
          const id = children(value).find((n) => n.cls === 2 && n.tagNumber === 0);
          if (id) info.details = [bytesToHex(id.content, ":")];
          break;
        }
        case "2.5.29.31":
          info.details = distributionPointUris(value);
          break;
        case "1.3.6.1.5.5.7.1.1":
          for (const access of children(value)) {
            const [method, location] = sequence(access, 2, "Access description");
            if (location.cls === 2 && location.tagNumber === 6) {
              const methodOid = readOid(method);
              info.details.push(`${ACCESS_METHODS[methodOid] ?? methodOid}: ${new TextDecoder().decode(location.content)}`);
            }
          }
          break;
        default:
      }
    } catch {
      // An extension this tool cannot read is still listed, flagged so the UI can say so.
      info.details = [];
      info.unreadable = true;
    }
    out.push(info);
  }
  return out;
}

function pathLengthOf(details: string[]): number | undefined {
  const match = /^Path length: (\d+)$/.exec(details.find((d) => d.startsWith("Path length")) ?? "");
  return match ? Number(match[1]) : undefined;
}

/** The extensions that were present but could not be decoded. */
export function unreadableExtensions(extensions: ExtensionInfo[]): ExtensionInfo[] {
  return extensions.filter((e) => e.unreadable);
}

export function parseCertificate(der: Uint8Array): CertificateInfo {
  const [tbs] = sequence(parseDer(der), 3, "Certificate");
  const fields = sequence(tbs, 6, "Certificate body");
  let index = 0;
  let version = 1;
  if (fields[0].cls === 2 && fields[0].tagNumber === 0) {
    version = readSmallInt(children(fields[0])[0]) + 1;
    index = 1;
  }
  const serial = expectTag(fields[index], TAG.INTEGER, "Serial number");
  const signatureOid = readOid(sequence(fields[index + 1], 1, "Signature algorithm")[0]);
  const issuer = parseName(fields[index + 2]);
  const [notBefore, notAfter] = sequence(fields[index + 3], 2, "Validity").map(parseTime);
  const subject = parseName(fields[index + 4]);
  const publicKey = parsePublicKey(fields[index + 5]);

  let extensions: ExtensionInfo[] = [];
  const extensionsField = fields.slice(index + 6).find((f) => f.cls === 2 && f.tagNumber === 3);
  if (extensionsField) extensions = parseExtensions(children(extensionsField)[0]);

  const detailsOf = (oid: string): string[] => extensions.find((e) => e.oid === oid)?.details ?? [];
  const basic = extensions.find((e) => e.oid === "2.5.29.19");
  const subjectText = nameText(subject);
  const issuerText = nameText(issuer);
  return {
    version,
    serialHex: bytesToHex(serial.content[0] === 0 && serial.content.length > 1 ? serial.content.subarray(1) : serial.content, ":"),
    subject,
    issuer,
    subjectText,
    issuerText,
    notBefore,
    notAfter,
    signatureAlgorithm: signatureAlgorithmName(signatureOid),
    publicKey,
    selfSigned: subjectText === issuerText,
    subjectAltNames: detailsOf("2.5.29.17"),
    keyUsage: detailsOf("2.5.29.15"),
    extendedKeyUsage: detailsOf("2.5.29.37"),
    basicConstraints: !basic
      ? null
      : basic.unreadable
        ? { ca: null, unreadable: true }
        : {
            ca: basic.details.includes("CA: yes"),
            pathLength: pathLengthOf(basic.details),
          },
    extensions,
  };
}

export function certificateStatus(info: Pick<CertificateInfo, "notBefore" | "notAfter">, now: Date): CertificateStatus {
  if (now.getTime() > info.notAfter.getTime()) return "expired";
  if (now.getTime() < info.notBefore.getTime()) return "not-yet-valid";
  return "valid";
}

async function digestHex(algorithm: "SHA-1" | "SHA-256", data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data);
  return bytesToHex(new Uint8Array(await crypto.subtle.digest(algorithm, copy)), ":").toUpperCase();
}

export async function fingerprints(der: Uint8Array): Promise<{ sha1: string; sha256: string }> {
  const [sha1, sha256] = await Promise.all([digestHex("SHA-1", der), digestHex("SHA-256", der)]);
  return { sha1, sha256 };
}

export interface DecodedCertificate {
  info: CertificateInfo;
  der: Uint8Array;
  sha1: string;
  sha256: string;
}

const CERTIFICATE_LABELS = new Set(["CERTIFICATE", "TRUSTED CERTIFICATE", "X509 CERTIFICATE"]);

/**
 * The DER blobs in pasted text: every certificate block of a PEM bundle, or one
 * Base64 DER certificate. A private key block is refused outright, unread.
 */
export function derListFromText(text: string, labels: ReadonlySet<string>, what: string): ToolResult<Uint8Array[]> {
  const trimmed = text.trim();
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(trimmed)) {
    return fail("That looks like a private key. Private keys do not belong here: only paste public certificates.");
  }
  try {
    if (trimmed.includes("-----BEGIN")) {
      const blocks = pemBlocks(trimmed);
      const wanted = blocks.filter((b) => labels.has(b.label));
      if (wanted.length === 0) {
        return fail(
          blocks.length > 0
            ? `No ${what} found: the pasted block is a ${blocks[0].label.toLowerCase()}.`
            : `No complete PEM block found. Expected -----BEGIN ${[...labels][0]}----- ... -----END ${[...labels][0]}-----.`,
        );
      }
      return ok(wanted.map((b) => b.der));
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Could not read the PEM text.");
  }
  const der = base64ToBytes(trimmed);
  if (!der) return fail(`Invalid Base64. Paste a PEM block or a Base64-encoded DER ${what}.`);
  return ok([der]);
}

/** Decodes pasted PEM or Base64 DER text, or file bytes that are DER or PEM, into certificates. */
export async function decodeCertificates(input: string | Uint8Array): Promise<ToolResult<DecodedCertificate[]>> {
  let ders: Uint8Array[];
  if (typeof input === "string") {
    const list = derListFromText(input, CERTIFICATE_LABELS, "certificate");
    if (!list.ok) return list;
    ders = list.value;
  } else {
    const head = new TextDecoder("latin1").decode(input.subarray(0, 64));
    if (head.includes("-----BEGIN")) return decodeCertificates(new TextDecoder().decode(input));
    ders = [input];
  }
  const out: DecodedCertificate[] = [];
  for (const [index, der] of ders.entries()) {
    try {
      const info = parseCertificate(der);
      out.push({ info, der, ...(await fingerprints(der)) });
    } catch (error) {
      const where = ders.length > 1 ? ` (certificate ${index + 1})` : "";
      return fail(`Could not read the certificate${where}: ${error instanceof Error ? error.message : "invalid data"}`);
    }
  }
  return ok(out);
}

