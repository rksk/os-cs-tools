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

/**
 * A strict reader for DER (the encoding X.509, PKCS#10 and PKCS#12 use), plus
 * the byte and OID helpers the certificate tools share. Definite lengths only:
 * a BER indefinite length or an overrun is reported, never guessed at.
 */

export class Asn1Error extends Error {}

export interface Asn1Node {
  /** The identifier octet, e.g. 0x30 for SEQUENCE. */
  tag: number;
  /** Tag class: 0 universal, 1 application, 2 context-specific, 3 private. */
  cls: number;
  constructed: boolean;
  /** Tag number without the class and constructed bits. */
  tagNumber: number;
  /** The content octets. */
  content: Uint8Array;
  /** The whole element (identifier, length and content). */
  raw: Uint8Array;
}

export const TAG = {
  BOOLEAN: 0x01,
  INTEGER: 0x02,
  BIT_STRING: 0x03,
  OCTET_STRING: 0x04,
  NULL: 0x05,
  OID: 0x06,
  UTF8_STRING: 0x0c,
  SEQUENCE: 0x30,
  SET: 0x31,
  PRINTABLE_STRING: 0x13,
  T61_STRING: 0x14,
  IA5_STRING: 0x16,
  UTC_TIME: 0x17,
  GENERALIZED_TIME: 0x18,
  BMP_STRING: 0x1e,
} as const;

/** Reads one element at `offset`; `end` bounds it (defaults to the end of the data). */
export function readNode(data: Uint8Array, offset = 0, end = data.length): { node: Asn1Node; next: number } {
  if (offset >= end) throw new Asn1Error("Unexpected end of data.");
  const tag = data[offset];
  if ((tag & 0x1f) === 0x1f) throw new Asn1Error("Multi-byte ASN.1 tags are not supported.");
  if (offset + 1 >= end) throw new Asn1Error("Truncated ASN.1 length.");
  let length = data[offset + 1];
  let headerLength = 2;
  if (length === 0x80) throw new Asn1Error("BER indefinite lengths are not supported (DER only).");
  if (length > 0x80) {
    const count = length & 0x7f;
    if (count > 4) throw new Asn1Error("ASN.1 length is too large.");
    if (offset + 2 + count > end) throw new Asn1Error("Truncated ASN.1 length.");
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + data[offset + 2 + i];
    headerLength = 2 + count;
  }
  const start = offset + headerLength;
  const stop = start + length;
  if (stop > end) throw new Asn1Error("Truncated data: an element is longer than its container.");
  return {
    node: {
      tag,
      cls: tag >> 6,
      constructed: (tag & 0x20) !== 0,
      tagNumber: tag & 0x1f,
      content: data.subarray(start, stop),
      raw: data.subarray(offset, stop),
    },
    next: stop,
  };
}

/** Parses data that must be exactly one element. */
export function parseDer(data: Uint8Array): Asn1Node {
  const { node, next } = readNode(data);
  if (next !== data.length) throw new Asn1Error("Unexpected data after the end of the structure.");
  return node;
}

/** The elements inside a constructed node. */
export function children(node: Asn1Node): Asn1Node[] {
  if (!node.constructed) throw new Asn1Error("Expected a constructed ASN.1 element.");
  const out: Asn1Node[] = [];
  let offset = 0;
  while (offset < node.content.length) {
    const { node: child, next } = readNode(node.content, offset);
    out.push(child);
    offset = next;
  }
  return out;
}

/** The children of `node`, which must be a SEQUENCE or SET with at least `min` of them. */
export function sequence(node: Asn1Node, min: number, what: string): Asn1Node[] {
  if (node.tag !== TAG.SEQUENCE && node.tag !== TAG.SET) throw new Asn1Error(`${what}: expected a SEQUENCE.`);
  const list = children(node);
  if (list.length < min) throw new Asn1Error(`${what}: too few fields.`);
  return list;
}

export function expectTag(node: Asn1Node, tag: number, what: string): Asn1Node {
  if (node.tag !== tag) throw new Asn1Error(`${what}: unexpected ASN.1 type 0x${node.tag.toString(16)}.`);
  return node;
}

export function readOid(node: Asn1Node): string {
  expectTag(node, TAG.OID, "Object identifier");
  const bytes = node.content;
  if (bytes.length === 0) throw new Asn1Error("Empty object identifier.");
  const parts: number[] = [];
  let value = 0;
  for (const byte of bytes) {
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  if (bytes[bytes.length - 1] & 0x80) throw new Asn1Error("Truncated object identifier.");
  const first = parts[0] < 80 ? Math.floor(parts[0] / 40) : 2;
  const second = parts[0] - first * 40;
  return [first, second, ...parts.slice(1)].join(".");
}

/** Longest INTEGER content accepted: far above an RSA-16384 modulus or any certificate serial. */
export const MAX_INTEGER_BYTES = 8192;

/** The INTEGER's content with redundant leading zero bytes removed, after checking it is present and non-negative. */
function nonNegativeMagnitude(node: Asn1Node): Uint8Array {
  expectTag(node, TAG.INTEGER, "Integer");
  const bytes = node.content;
  if (bytes.length === 0) throw new Asn1Error("Empty integer.");
  if (bytes[0] & 0x80) throw new Asn1Error("Negative integers are not allowed here.");
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  return bytes.subarray(start);
}

/** A non-negative INTEGER as a bigint (leading sign byte allowed). Length is checked before any conversion. */
export function readBigInt(node: Asn1Node): bigint {
  const bytes = nonNegativeMagnitude(node);
  if (bytes.length > MAX_INTEGER_BYTES) throw new Asn1Error("Integer is too large.");
  return BigInt(`0x${bytesToHex(bytes)}`);
}

/** A non-negative INTEGER that fits a safe JavaScript number. */
export function readSmallInt(node: Asn1Node): number {
  const bytes = nonNegativeMagnitude(node);
  if (bytes.length > 7) throw new Asn1Error("Integer is too large.");
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  if (value > Number.MAX_SAFE_INTEGER) throw new Asn1Error("Integer is too large.");
  return value;
}

/** Text of a string element, decoded by its type. */
export function readString(node: Asn1Node): string {
  switch (node.tag) {
    case TAG.UTF8_STRING:
      return new TextDecoder("utf-8").decode(node.content);
    case TAG.BMP_STRING: {
      if (node.content.length % 2 !== 0) throw new Asn1Error("Invalid BMPString length.");
      let text = "";
      for (let i = 0; i < node.content.length; i += 2) text += String.fromCharCode((node.content[i] << 8) | node.content[i + 1]);
      return text;
    }
    case TAG.PRINTABLE_STRING:
    case TAG.IA5_STRING:
    case TAG.T61_STRING:
    case 0x1a: // VisibleString
    case 0x12: // NumericString
      return Array.from(node.content, (b) => String.fromCharCode(b)).join("");
    default:
      return new TextDecoder("utf-8").decode(node.content);
  }
}

export function bytesToHex(bytes: Uint8Array, separator = ""): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(separator);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Strict standard Base64 (whitespace ignored). Returns null when it is not valid. */
export function base64ToBytes(text: string): Uint8Array | null {
  const compact = text.replace(/\s+/g, "");
  if (compact.length === 0 || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null;
  const binary = atob(compact);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** A DER blob as PEM text with 64-column lines. */
export function toPem(der: Uint8Array, label: string): string {
  const lines = bytesToBase64(der).match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

export interface PemBlock {
  label: string;
  der: Uint8Array;
}

/**
 * The PEM blocks in some text. Throws when a block's body is not valid Base64.
 * Text with no block at all returns an empty list.
 */
export function pemBlocks(text: string): PemBlock[] {
  const blocks: PemBlock[] = [];
  const pattern = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
  for (const match of text.matchAll(pattern)) {
    const body = match[2].replace(/^[A-Za-z0-9-]+:.*$/gm, "");
    const der = base64ToBytes(body);
    if (!der) throw new Asn1Error(`The ${match[1]} block is not valid Base64.`);
    blocks.push({ label: match[1], der });
  }
  return blocks;
}

const OID_NAMES: Record<string, string> = {
  "2.5.4.3": "CN",
  "2.5.4.4": "SN",
  "2.5.4.5": "serialNumber",
  "2.5.4.6": "C",
  "2.5.4.7": "L",
  "2.5.4.8": "ST",
  "2.5.4.9": "street",
  "2.5.4.10": "O",
  "2.5.4.11": "OU",
  "2.5.4.12": "title",
  "2.5.4.17": "postalCode",
  "2.5.4.42": "GN",
  "0.9.2342.19200300.100.1.25": "DC",
  "0.9.2342.19200300.100.1.1": "UID",
  "1.2.840.113549.1.9.1": "emailAddress",
};

/** Short name of a distinguished-name attribute (CN, O, ...), or the dotted OID. */
export function attributeName(oid: string): string {
  return OID_NAMES[oid] ?? oid;
}
