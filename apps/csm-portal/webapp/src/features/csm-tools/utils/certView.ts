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

import type { DetailRow } from "@features/csm-tools/components/DetailSection";
import type { CertificateStatus, NameAttribute, PublicKeyInfo } from "@features/csm-tools/utils/x509";

const NAME_LABELS: Record<string, string> = {
  CN: "Common name",
  O: "Organization",
  OU: "Organizational unit",
  L: "Locality",
  ST: "State or province",
  C: "Country",
  emailAddress: "Email",
  DC: "Domain component",
  serialNumber: "Serial number",
};

export function nameRows(attributes: NameAttribute[]): DetailRow[] {
  const seen = new Map<string, number>();
  return attributes.map((a) => {
    const count = (seen.get(a.name) ?? 0) + 1;
    seen.set(a.name, count);
    const label = NAME_LABELS[a.name] ?? a.name;
    // A repeated attribute (two OU entries) keeps a distinct label.
    return { label: count > 1 ? `${label} ${count}` : label, value: a.value };
  });
}

export function keyText(key: PublicKeyInfo): string {
  const parts = [key.algorithm];
  if (key.curve) parts.push(`curve ${key.curve}`);
  if (key.sizeBits) parts.push(`${key.sizeBits} bits`);
  return parts.length > 1 ? `${parts[0]} (${parts.slice(1).join(", ")})` : parts[0];
}

export function statusMessage(status: CertificateStatus, notBefore: Date, notAfter: Date): { severity: "success" | "error" | "warning"; text: string } {
  if (status === "expired") return { severity: "error", text: `Expired on ${notAfter.toUTCString()}.` };
  if (status === "not-yet-valid") return { severity: "warning", text: `Not valid yet: it starts on ${notBefore.toUTCString()}.` };
  return { severity: "success", text: `Within its validity period: not expired, valid until ${notAfter.toUTCString()}.` };
}

