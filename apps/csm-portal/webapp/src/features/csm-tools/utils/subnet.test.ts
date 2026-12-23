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
import { calculateSubnet } from "./subnet";

function calc(address: string, prefix = ""): ReturnType<typeof calculateSubnet> {
  return calculateSubnet(address, prefix);
}

describe("calculateSubnet", () => {
  it("works out a /24 from CIDR in either box", () => {
    for (const result of [calc("192.0.2.10/24"), calc("192.0.2.10", "24"), calc("192.0.2.10", "/24"), calc("192.0.2.10", "255.255.255.0")]) {
      expect(result).toEqual({
        ok: true,
        value: {
          address: "192.0.2.10",
          prefix: 24,
          mask: "255.255.255.0",
          wildcard: "0.0.0.255",
          network: "192.0.2.0",
          broadcast: "192.0.2.255",
          firstHost: "192.0.2.1",
          lastHost: "192.0.2.254",
          totalAddresses: 256,
          usableHosts: 254,
          addressClass: "C",
          scope: "Documentation (TEST-NET-1)",
          binary: {
            address: "11000000.00000000.00000010.00001010",
            mask: "11111111.11111111.11111111.00000000",
            network: "11000000.00000000.00000010.00000000",
          },
        },
      });
    }
  });

  it("handles a mask that is not on a byte boundary", () => {
    const result = calc("172.16.37.200", "255.255.252.0");
    expect(result.ok && result.value).toMatchObject({
      prefix: 22,
      network: "172.16.36.0",
      broadcast: "172.16.39.255",
      firstHost: "172.16.36.1",
      lastHost: "172.16.39.254",
      usableHosts: 1022,
      wildcard: "0.0.3.255",
      scope: "Private (RFC 1918)",
    });
  });

  it("covers the edge prefixes /0, /31 and /32", () => {
    expect(calc("198.51.100.77/32").ok && calc("198.51.100.77/32")).toMatchObject({
      value: { network: "198.51.100.77", broadcast: "198.51.100.77", firstHost: "198.51.100.77", lastHost: "198.51.100.77", usableHosts: 1, totalAddresses: 1 },
    });
    expect(calc("198.51.100.77/31")).toMatchObject({
      value: { network: "198.51.100.76", broadcast: "198.51.100.77", firstHost: "198.51.100.76", lastHost: "198.51.100.77", usableHosts: 2, totalAddresses: 2 },
    });
    expect(calc("8.8.8.8/0")).toMatchObject({
      value: { network: "0.0.0.0", broadcast: "255.255.255.255", mask: "0.0.0.0", wildcard: "255.255.255.255", totalAddresses: 4294967296, usableHosts: 4294967294, scope: "Public" },
    });
  });

  it("classifies addresses", () => {
    const of = (ip: string): string | undefined => {
      const r = calc(ip, "24");
      return r.ok ? `${r.value.addressClass} ${r.value.scope}` : undefined;
    };
    expect(of("10.1.2.3")).toBe("A Private (RFC 1918)");
    expect(of("127.0.0.1")).toBe("A Loopback");
    expect(of("100.64.1.1")).toBe("A Shared address space (RFC 6598)");
    expect(of("169.254.1.1")).toBe("B Link-local");
    expect(of("192.168.1.1")).toBe("C Private (RFC 1918)");
    expect(of("224.0.0.5")).toBe("D (multicast) Multicast");
    expect(of("250.1.1.1")).toBe("E (reserved) Reserved");
    expect(of("203.0.113.9")).toBe("C Documentation (TEST-NET-3)");
  });

  it("rejects bad addresses, prefixes and masks with a message", () => {
    for (const [address, prefix] of [["300.1.1.1", "24"], ["1.2.3", "24"], ["01.2.3.4", "24"], ["1.2.3.4.5", "24"], ["a.b.c.d", "24"], ["", "24"]]) {
      expect(calc(address, prefix)).toEqual({ ok: false, error: expect.stringMatching(/valid IPv4 address/) });
    }
    expect(calc("192.0.2.1", "")).toEqual({ ok: false, error: expect.stringMatching(/Enter a prefix length/) });
    for (const prefix of ["33", "-1", "255.0.255.0", "255.255.255.1", "abc", "0.0.0.255"]) {
      expect(calc("192.0.2.1", prefix)).toEqual({ ok: false, error: expect.stringMatching(/prefix length from 0 to 32/) });
    }
  });
});
