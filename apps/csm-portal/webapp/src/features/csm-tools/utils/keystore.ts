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
  readString,
  sequence,
  type Asn1Node,
} from "@features/csm-tools/utils/asn1";
import { fail, ok, type ToolResult } from "@features/csm-tools/utils/result";

/**
 * Reads Java keystores (JKS) and PKCS#12 files in the browser, listing aliases
 * and certificates. It never decrypts private keys: a key entry shows its alias
 * and certificate chain only.
 *
 * JKS: certificates are stored in the clear. With the store password the
 * file's integrity digest is checked, so a wrong password is reported.
 *
 * PKCS#12: the password is checked against the file's MAC. Encrypted
 * certificate containers are read when they use PBES2 (PBKDF2 with AES-CBC,
 * the default of current OpenSSL and Java), which Web Crypto can decrypt.
 * Files protected with the legacy PBE ciphers (3DES, RC2) are refused with an
 * explanation instead of being half-read.
 */

export interface KeystoreEntry {
  alias: string;
  kind: "private-key" | "certificate";
  /** When a JKS entry was created. */
  created?: Date;
  /** DER certificates: the chain of a key entry, or the single certificate. */
  certificates: Uint8Array[];
}

export interface KeystoreContents {
  format: "JKS" | "PKCS#12";
  entries: KeystoreEntry[];
  /** True when the password was checked against the file's integrity digest or MAC. */
  passwordChecked: boolean;
}

export const MAX_KEYSTORE_BYTES = 10 * 1024 * 1024;

const WRONG_PASSWORD = "Wrong password, or the file has been modified.";

const copy = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);

// -------------------------------------------------------------------- JKS

class Reader {
  private offset = 0;
  constructor(private readonly data: Uint8Array) {}
  get position(): number {
    return this.offset;
  }
  take(length: number): Uint8Array {
    if (length < 0 || this.offset + length > this.data.length) throw new Asn1Error("The file is truncated or damaged.");
    const out = this.data.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }
  u16(): number {
    const b = this.take(2);
    return (b[0] << 8) | b[1];
  }
  u32(): number {
    const b = this.take(4);
    return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  }
  utf(): string {
    return new TextDecoder("utf-8").decode(this.take(this.u16()));
  }
}

async function jksDigest(password: string, body: Uint8Array): Promise<Uint8Array> {
  const pass = new Uint8Array(password.length * 2);
  for (let i = 0; i < password.length; i++) {
    pass[i * 2] = password.charCodeAt(i) >> 8;
    pass[i * 2 + 1] = password.charCodeAt(i) & 0xff;
  }
  const salt = new TextEncoder().encode("Mighty Aphrodite");
  return new Uint8Array(await crypto.subtle.digest("SHA-1", copy(concatBytes(pass, salt, body))));
}

async function readJks(data: Uint8Array, password: string): Promise<ToolResult<KeystoreContents>> {
  if (data.length < 12 + 20) return fail("The file is too short to be a JKS keystore.");
  const body = data.subarray(0, data.length - 20);
  const reader = new Reader(body);
  reader.u32();
  const version = reader.u32();
  if (version !== 1 && version !== 2) return fail(`Unsupported JKS version ${version}.`);
  const count = reader.u32();
  if (count > body.length) return fail("The file is truncated or damaged.");

  let passwordChecked = false;
  if (password) {
    const expected = await jksDigest(password, body);
    if (bytesToHex(expected) !== bytesToHex(data.subarray(data.length - 20))) return fail(WRONG_PASSWORD);
    passwordChecked = true;
  }

  const entries: KeystoreEntry[] = [];
  for (let i = 0; i < count; i++) {
    const tag = reader.u32();
    const alias = reader.utf();
    const high = reader.u32();
    const low = reader.u32();
    const created = new Date(high * 0x100000000 + low);
    const certificates: Uint8Array[] = [];
    const certificate = (): void => {
      reader.utf(); // certificate type, normally X.509
      certificates.push(new Uint8Array(reader.take(reader.u32())));
    };
    if (tag === 2) {
      certificate();
      entries.push({ alias, kind: "certificate", created, certificates });
    } else if (tag === 1) {
      reader.take(reader.u32()); // the protected private key: skipped, never read
      const chain = reader.u32();
      if (chain > body.length) throw new Asn1Error("The file is truncated or damaged.");
      for (let c = 0; c < chain; c++) certificate();
      entries.push({ alias, kind: "private-key", created, certificates });
    } else {
      return fail(`Unknown JKS entry type ${tag}.`);
    }
  }
  return ok({ format: "JKS", entries, passwordChecked });
}

// ----------------------------------------------------------------- PKCS#12

const OID = {
  data: "1.2.840.113549.1.7.1",
  encryptedData: "1.2.840.113549.1.7.6",
  keyBag: "1.2.840.113549.1.12.10.1.1",
  shroudedKeyBag: "1.2.840.113549.1.12.10.1.2",
  certBag: "1.2.840.113549.1.12.10.1.3",
  x509: "1.2.840.113549.1.9.22.1",
  friendlyName: "1.2.840.113549.1.9.20",
  localKeyId: "1.2.840.113549.1.9.21",
  pbes2: "1.2.840.113549.1.5.13",
  pbkdf2: "1.2.840.113549.1.5.12",
} as const;

const HASHES: Record<string, { name: "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512"; size: number; block: number }> = {
  "1.3.14.3.2.26": { name: "SHA-1", size: 20, block: 64 },
  "2.16.840.1.101.3.4.2.1": { name: "SHA-256", size: 32, block: 64 },
  "2.16.840.1.101.3.4.2.2": { name: "SHA-384", size: 48, block: 128 },
  "2.16.840.1.101.3.4.2.3": { name: "SHA-512", size: 64, block: 128 },
};

const PRFS: Record<string, "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512"> = {
  "1.2.840.113549.2.7": "SHA-1",
  "1.2.840.113549.2.9": "SHA-256",
  "1.2.840.113549.2.10": "SHA-384",
  "1.2.840.113549.2.11": "SHA-512",
};

const AES_CBC: Record<string, number> = {
  "2.16.840.1.101.3.4.1.2": 16,
  "2.16.840.1.101.3.4.1.22": 24,
  "2.16.840.1.101.3.4.1.42": 32,
};

const LEGACY_PBE = /^1\.2\.840\.113549\.1\.12\.1\.\d+$/;
/** Most iterations any one derivation may ask for. */
const MAX_ITERATIONS = 2_000_000;
/** Most iterations all derivations in one file may use together (the MAC and every container). */
export const MAX_TOTAL_ITERATIONS = 2_000_000;
/** Most encrypted or plain safe containers read from one file. */
export const MAX_SAFE_CONTAINERS = 16;

class UnsupportedKeystore extends Error {}
class Cancelled extends Error {}

/** Work allowed for one file, shared by every derivation, and the signal that can stop it. */
interface Budget {
  remaining: number;
  signal?: AbortSignal;
}

function checkCancelled(budget: Budget): void {
  if (budget.signal?.aborted) throw new Cancelled("Cancelled.");
}

/** Takes `iterations` from the file's total budget, or refuses the file. */
function spend(budget: Budget, iterations: number): void {
  checkCancelled(budget);
  if (iterations > MAX_ITERATIONS) throw new UnsupportedKeystore("The file asks for an unreasonable number of iterations.");
  if (iterations > budget.remaining) {
    throw new UnsupportedKeystore("The file asks for more key-derivation work in total than this tool allows, so it was not opened.");
  }
  budget.remaining -= iterations;
}

function bmpPassword(password: string): Uint8Array {
  const out = new Uint8Array(password.length * 2 + 2);
  for (let i = 0; i < password.length; i++) {
    out[i * 2] = password.charCodeAt(i) >> 8;
    out[i * 2 + 1] = password.charCodeAt(i) & 0xff;
  }
  return out;
}

/** The PKCS#12 key derivation of RFC 7292 appendix B, with the file's hash. */
async function pkcs12Kdf(
  hash: { name: string; size: number; block: number },
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  id: number,
  length: number,
  budget: Budget,
): Promise<Uint8Array> {
  const { size: u, block: v } = hash;
  const fill = (input: Uint8Array): Uint8Array => {
    if (input.length === 0) return new Uint8Array(0);
    const out = new Uint8Array(Math.ceil(input.length / v) * v);
    for (let i = 0; i < out.length; i++) out[i] = input[i % input.length];
    return out;
  };
  const diversifier = new Uint8Array(v).fill(id);
  const state = concatBytes(fill(salt), fill(password));
  const out: Uint8Array[] = [];
  for (let produced = 0; produced < length; produced += u) {
    let a = new Uint8Array(await crypto.subtle.digest(hash.name, copy(concatBytes(diversifier, state))));
    for (let i = 1; i < iterations; i++) {
      checkCancelled(budget);
      a = new Uint8Array(await crypto.subtle.digest(hash.name, copy(a)));
    }
    out.push(a);
    if (produced + u >= length) break;
    const b = new Uint8Array(v);
    for (let i = 0; i < v; i++) b[i] = a[i % u];
    for (let j = 0; j < state.length; j += v) {
      let carry = 1;
      for (let k = v - 1; k >= 0; k--) {
        const sum = state[j + k] + b[k] + carry;
        state[j + k] = sum & 0xff;
        carry = sum >> 8;
      }
    }
  }
  return concatBytes(...out).subarray(0, length);
}

async function verifyMac(pfx: Asn1Node[], authSafe: Uint8Array, password: string, budget: Budget): Promise<boolean | null> {
  const macData = pfx[2];
  if (!macData) return null;
  const [digestInfo, saltNode, iterNode] = sequence(macData, 2, "MAC data");
  const [algorithm, digestNode] = sequence(digestInfo, 2, "MAC digest");
  const hash = HASHES[readOid(sequence(algorithm, 1, "MAC algorithm")[0])];
  if (!hash) throw new UnsupportedKeystore("This file's integrity MAC uses a hash this tool cannot check.");
  const iterations = iterNode ? readSmallInt(iterNode) : 1;
  if (iterations > MAX_ITERATIONS) throw new UnsupportedKeystore("The file asks for an unreasonable number of iterations.");
  const salt = expectTag(saltNode, TAG.OCTET_STRING, "MAC salt").content;
  const expected = bytesToHex(expectTag(digestNode, TAG.OCTET_STRING, "MAC digest").content);
  // An empty password is written two ways in the wild: with and without the BMPString terminator.
  const candidates = password === "" ? [bmpPassword(""), new Uint8Array(0)] : [bmpPassword(password)];
  for (const candidate of candidates) {
    spend(budget, iterations);
    const key = await pkcs12Kdf(hash, candidate, salt, iterations, 3, hash.size, budget);
    const hmacKey = await crypto.subtle.importKey("raw", copy(key), { name: "HMAC", hash: hash.name }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, copy(authSafe)));
    if (bytesToHex(mac) === expected) return true;
  }
  return false;
}

/** Decrypts an EncryptedData container written with PBES2 (PBKDF2 + AES-CBC). */
async function decryptPbes2(algorithm: Asn1Node, ciphertext: Uint8Array, password: string, budget: Budget): Promise<Uint8Array> {
  const [oidNode, params] = sequence(algorithm, 1, "Encryption algorithm");
  const oid = readOid(oidNode);
  if (LEGACY_PBE.test(oid)) {
    throw new UnsupportedKeystore(
      "This PKCS#12 file protects its certificates with a legacy cipher (3DES or RC2) that browsers cannot decrypt. " +
        "Re-export it with current encryption (for example with OpenSSL 3, or keytool on a recent Java) and open that file.",
    );
  }
  if (oid !== OID.pbes2 || !params) throw new UnsupportedKeystore(`Unsupported encryption algorithm ${oid}.`);
  const [kdf, scheme] = sequence(params, 2, "PBES2 parameters");
  const [kdfOid, kdfParams] = sequence(kdf, 2, "Key derivation function");
  if (readOid(kdfOid) !== OID.pbkdf2) throw new UnsupportedKeystore("Unsupported key derivation function.");
  const kdfFields = sequence(kdfParams, 2, "PBKDF2 parameters");
  const salt = expectTag(kdfFields[0], TAG.OCTET_STRING, "PBKDF2 salt").content;
  const iterations = readSmallInt(kdfFields[1]);
  if (iterations > MAX_ITERATIONS) throw new UnsupportedKeystore("The file asks for an unreasonable number of iterations.");
  let hash: "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512" = "SHA-1";
  for (const field of kdfFields.slice(2)) {
    if (field.tag === TAG.SEQUENCE) {
      const prf = PRFS[readOid(sequence(field, 1, "PBKDF2 PRF")[0])];
      if (!prf) throw new UnsupportedKeystore("Unsupported PBKDF2 hash.");
      hash = prf;
    }
  }
  const [schemeOid, iv] = sequence(scheme, 2, "Encryption scheme");
  const keyLength = AES_CBC[readOid(schemeOid)];
  if (!keyLength) throw new UnsupportedKeystore("Unsupported cipher: only AES-CBC is supported.");
  // One derivation cannot be interrupted once started, so it is charged and checked before it begins and after it ends.
  spend(budget, iterations);
  const base = await crypto.subtle.importKey("raw", copy(new TextEncoder().encode(password)), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: copy(salt), iterations, hash },
    base,
    { name: "AES-CBC", length: keyLength * 8 },
    false,
    ["decrypt"],
  );
  checkCancelled(budget);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: copy(expectTag(iv, TAG.OCTET_STRING, "IV").content) }, key, copy(ciphertext)));
}

interface Bag {
  kind: "key" | "certificate";
  alias?: string;
  localKeyId?: string;
  der?: Uint8Array;
}

function readBags(contents: Uint8Array): Bag[] {
  const bags: Bag[] = [];
  for (const bag of children(parseDer(contents))) {
    const [bagId, bagValue, attributes] = sequence(bag, 2, "Safe bag");
    const id = readOid(bagId);
    let alias: string | undefined;
    let localKeyId: string | undefined;
    if (attributes) {
      for (const attribute of children(attributes)) {
        const [attrId, values] = sequence(attribute, 2, "Bag attribute");
        const first = children(values)[0];
        switch (readOid(attrId)) {
          case OID.friendlyName:
            alias = readString(first);
            break;
          case OID.localKeyId:
            localKeyId = bytesToHex(first.content);
            break;
          default:
        }
      }
    }
    if (id === OID.keyBag || id === OID.shroudedKeyBag) {
      bags.push({ kind: "key", alias, localKeyId });
    } else if (id === OID.certBag) {
      const [certType, certValue] = sequence(children(bagValue)[0], 2, "Certificate bag");
      if (readOid(certType) === OID.x509) {
        const der = expectTag(children(certValue)[0], TAG.OCTET_STRING, "Certificate").content;
        bags.push({ kind: "certificate", alias, localKeyId, der: new Uint8Array(der) });
      }
    }
  }
  return bags;
}

async function readPkcs12(data: Uint8Array, password: string, signal?: AbortSignal): Promise<ToolResult<KeystoreContents>> {
  const pfx = sequence(parseDer(data), 2, "PKCS#12 file");
  if (readSmallInt(pfx[0]) !== 3) return fail("Unsupported PKCS#12 version.");
  const [contentType, content] = sequence(pfx[1], 2, "PKCS#12 content");
  if (readOid(contentType) !== OID.data) {
    return fail("This PKCS#12 file is protected with a public-key signature instead of a password, which is not supported.");
  }
  const authSafe = expectTag(children(content)[0], TAG.OCTET_STRING, "Authenticated safe").content;

  const budget: Budget = { remaining: MAX_TOTAL_ITERATIONS, signal };
  const mac = await verifyMac(pfx, authSafe, password, budget);
  if (mac === false) return fail(WRONG_PASSWORD);

  const bags: Bag[] = [];
  const containers = children(parseDer(authSafe));
  if (containers.length > MAX_SAFE_CONTAINERS) {
    throw new UnsupportedKeystore(`The file has more than ${MAX_SAFE_CONTAINERS} safe containers, which is more than this tool will read.`);
  }
  for (const info of containers) {
    checkCancelled(budget);
    const [type, wrapped] = sequence(info, 2, "Safe container");
    const typeOid = readOid(type);
    const inner = children(wrapped)[0];
    if (typeOid === OID.data) {
      bags.push(...readBags(expectTag(inner, TAG.OCTET_STRING, "Safe contents").content));
    } else if (typeOid === OID.encryptedData) {
      const [, encrypted] = sequence(inner, 2, "Encrypted data");
      const [, algorithm, cipher] = sequence(encrypted, 3, "Encrypted content");
      if (cipher.cls !== 2 || cipher.tagNumber !== 0 || cipher.constructed) throw new UnsupportedKeystore("Unsupported encrypted content layout.");
      let plain: Uint8Array;
      try {
        plain = await decryptPbes2(algorithm, cipher.content, password, budget);
      } catch (error) {
        if (error instanceof UnsupportedKeystore || error instanceof Asn1Error || error instanceof Cancelled) throw error;
        return fail(WRONG_PASSWORD);
      }
      try {
        bags.push(...readBags(plain));
      } catch {
        return fail(WRONG_PASSWORD);
      }
    } else {
      throw new UnsupportedKeystore(`Unsupported container type ${typeOid}.`);
    }
  }

  const certificates = bags.filter((b) => b.kind === "certificate");
  const used = new Set<Bag>();
  const entries: KeystoreEntry[] = [];
  for (const key of bags.filter((b) => b.kind === "key")) {
    const chain = key.localKeyId ? certificates.filter((c) => c.localKeyId === key.localKeyId) : [];
    chain.forEach((c) => used.add(c));
    entries.push({
      alias: key.alias ?? chain.find((c) => c.alias)?.alias ?? "(no alias)",
      kind: "private-key",
      certificates: chain.map((c) => c.der as Uint8Array),
    });
  }
  for (const cert of certificates) {
    if (!used.has(cert)) entries.push({ alias: cert.alias ?? "(no alias)", kind: "certificate", certificates: [cert.der as Uint8Array] });
  }
  return ok({ format: "PKCS#12", entries, passwordChecked: mac === true });
}

/** Opens a keystore file's bytes. The password is used here and nowhere else. */
export async function readKeystore(data: Uint8Array, password: string, signal?: AbortSignal): Promise<ToolResult<KeystoreContents>> {
  if (data.length > MAX_KEYSTORE_BYTES) return fail("That file is larger than 10 MB, which is too big for a keystore.");
  if (data.length < 4) return fail("That file is too short to be a keystore.");
  if (signal?.aborted) return fail("Opening the keystore was cancelled.");
  try {
    if (data[0] === 0xfe && data[1] === 0xed && data[2] === 0xfe && data[3] === 0xed) return await readJks(data, password);
    if (data[0] === 0xce && data[1] === 0xce && data[2] === 0xce && data[3] === 0xce) {
      return fail("This is a JCEKS keystore, which is not supported. Convert it to JKS or PKCS#12 with keytool.");
    }
    if (new TextDecoder("latin1").decode(data.subarray(0, 40)).includes("-----BEGIN")) {
      return fail("This is a PEM text file, not a keystore. Use the Certificate Decoder for PEM certificates.");
    }
    if (data[0] === 0x30) return await readPkcs12(data, password, signal);
    return fail("Not a recognised keystore. Supported: JKS and PKCS#12 (.p12, .pfx).");
  } catch (error) {
    if (error instanceof Cancelled) return fail("Opening the keystore was cancelled.");
    if (error instanceof UnsupportedKeystore) return fail(error.message);
    if (error instanceof Asn1Error) return fail(`Could not read the keystore: ${error.message}`);
    return fail("Could not read the keystore. The file may be damaged.");
  }
}
