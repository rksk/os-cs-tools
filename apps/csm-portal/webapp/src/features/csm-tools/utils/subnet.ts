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

import { fail, ok, type ToolResult } from "@features/csm-tools/utils/result";

export interface SubnetResult {
  address: string;
  prefix: number;
  mask: string;
  wildcard: string;
  network: string;
  broadcast: string;
  /** First and last usable host; for a /32 both are the address, for a /31 both addresses. */
  firstHost: string;
  lastHost: string;
  totalAddresses: number;
  usableHosts: number;
  addressClass: string;
  scope: string;
  binary: { address: string; mask: string; network: string };
}

function parseIpv4(text: string): number | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    // Leading zeros are refused: some tools read them as octal.
    if (!/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

function ipText(value: number): string {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

function binaryText(value: number): string {
  return [24, 16, 8, 0].map((shift) => ((value >>> shift) & 255).toString(2).padStart(8, "0")).join(".");
}

function maskFor(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

/** Prefix length from "24", "/24" or a dotted mask; null when it is neither. */
function parsePrefix(text: string): number | null {
  const trimmed = text.trim().replace(/^\//, "");
  if (/^\d{1,2}$/.test(trimmed)) {
    const prefix = Number(trimmed);
    return prefix <= 32 ? prefix : null;
  }
  const mask = parseIpv4(trimmed);
  if (mask === null) return null;
  // A valid mask is ones followed by zeros.
  const inverted = ~mask >>> 0;
  if ((inverted & (inverted + 1)) !== 0 && inverted !== 0xffffffff) return null;
  return 32 - Math.log2(inverted + 1);
}

const RANGES: ReadonlyArray<{ network: string; prefix: number; scope: string }> = [
  { network: "0.0.0.0", prefix: 8, scope: "This network (0.0.0.0/8)" },
  { network: "10.0.0.0", prefix: 8, scope: "Private (RFC 1918)" },
  { network: "100.64.0.0", prefix: 10, scope: "Shared address space (RFC 6598)" },
  { network: "127.0.0.0", prefix: 8, scope: "Loopback" },
  { network: "169.254.0.0", prefix: 16, scope: "Link-local" },
  { network: "172.16.0.0", prefix: 12, scope: "Private (RFC 1918)" },
  { network: "192.0.2.0", prefix: 24, scope: "Documentation (TEST-NET-1)" },
  { network: "192.168.0.0", prefix: 16, scope: "Private (RFC 1918)" },
  { network: "198.51.100.0", prefix: 24, scope: "Documentation (TEST-NET-2)" },
  { network: "203.0.113.0", prefix: 24, scope: "Documentation (TEST-NET-3)" },
  { network: "224.0.0.0", prefix: 4, scope: "Multicast" },
  { network: "240.0.0.0", prefix: 4, scope: "Reserved" },
];

function scopeOf(address: number): string {
  for (const range of RANGES) {
    const network = parseIpv4(range.network) as number;
    if (((address ^ network) & maskFor(range.prefix)) >>> 0 === 0) return range.scope;
  }
  return "Public";
}

function classOf(address: number): string {
  const first = address >>> 24;
  if (first < 128) return "A";
  if (first < 192) return "B";
  if (first < 224) return "C";
  if (first < 240) return "D (multicast)";
  return "E (reserved)";
}

/**
 * Subnet maths for an IPv4 address and a prefix length or mask. `prefixText`
 * may be empty when `addressText` is written as "192.0.2.10/24".
 */
export function calculateSubnet(addressText: string, prefixText: string): ToolResult<SubnetResult> {
  let addressPart = addressText.trim();
  let prefixPart = prefixText.trim();
  if (!prefixPart && addressPart.includes("/")) [addressPart, prefixPart] = addressPart.split("/", 2);
  const address = parseIpv4(addressPart);
  if (address === null) return fail("Enter a valid IPv4 address such as 192.0.2.10 (four numbers from 0 to 255, no leading zeros).");
  if (!prefixPart) return fail("Enter a prefix length (24) or a subnet mask (255.255.255.0).");
  const prefix = parsePrefix(prefixPart);
  if (prefix === null) return fail("Enter a prefix length from 0 to 32, or a valid subnet mask such as 255.255.255.0.");

  const mask = maskFor(prefix);
  const network = (address & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  const total = 2 ** (32 - prefix);
  let firstHost = network + 1;
  let lastHost = broadcast - 1;
  let usable = Math.max(total - 2, 0);
  if (prefix === 32) {
    firstHost = lastHost = network;
    usable = 1;
  } else if (prefix === 31) {
    firstHost = network;
    lastHost = broadcast;
    usable = 2;
  }
  return ok({
    address: ipText(address),
    prefix,
    mask: ipText(mask),
    wildcard: ipText(~mask >>> 0),
    network: ipText(network),
    broadcast: ipText(broadcast),
    firstHost: ipText(firstHost),
    lastHost: ipText(lastHost),
    totalAddresses: total,
    usableHosts: usable,
    addressClass: classOf(address),
    scope: scopeOf(address),
    binary: { address: binaryText(address), mask: binaryText(mask), network: binaryText(network) },
  });
}
