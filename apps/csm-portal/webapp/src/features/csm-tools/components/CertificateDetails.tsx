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

import { Alert, Box, Stack } from "@wso2/oxygen-ui";
import type { JSX } from "react";
import DetailSection, { type DetailRow } from "@features/csm-tools/components/DetailSection";
import { keyText, nameRows, statusMessage } from "@features/csm-tools/utils/certView";
import UnreadableExtensionsAlert, { UNREADABLE_VALUE } from "@features/csm-tools/components/UnreadableExtensionsAlert";
import { certificateStatus, type DecodedCertificate } from "@features/csm-tools/utils/x509";

interface CertificateDetailsProps {
  certificate: DecodedCertificate;
  /** The moment the validity banner is judged against, read by the caller when the input changed. */
  now: Date;
  heading?: string;
}

/** Everything the certificate decoder and the keystore viewer show for one certificate. */
export default function CertificateDetails({ certificate, now, heading }: CertificateDetailsProps): JSX.Element {
  const { info, sha1, sha256 } = certificate;
  const status = statusMessage(certificateStatus(info, now), info.notBefore, info.notAfter);
  const usage: DetailRow[] = [];
  const broken = (oid: string): boolean => info.extensions.some((e) => e.oid === oid && e.unreadable);
  if (info.basicConstraints?.unreadable) {
    usage.push({ label: "Basic constraints", value: `Unknown: ${UNREADABLE_VALUE}` });
  } else if (info.basicConstraints) {
    usage.push({
      label: "Basic constraints",
      value: `${info.basicConstraints.ca ? "CA certificate" : "Not a CA"}${info.basicConstraints.pathLength !== undefined ? `, path length ${info.basicConstraints.pathLength}` : ""}`,
    });
  }
  if (broken("2.5.29.15")) usage.push({ label: "Key usage", value: UNREADABLE_VALUE });
  else if (info.keyUsage.length) usage.push({ label: "Key usage", value: info.keyUsage });
  if (broken("2.5.29.37")) usage.push({ label: "Extended key usage", value: UNREADABLE_VALUE });
  else if (info.extendedKeyUsage.length) usage.push({ label: "Extended key usage", value: info.extendedKeyUsage });
  const sanRows: DetailRow[] = broken("2.5.29.17")
    ? [{ label: "Names", value: UNREADABLE_VALUE }]
    : info.subjectAltNames.length
      ? [{ label: `Names (${info.subjectAltNames.length})`, value: info.subjectAltNames, mono: true }]
      : [];
  const others = info.extensions.filter((e) => !["2.5.29.15", "2.5.29.17", "2.5.29.19", "2.5.29.37"].includes(e.oid));

  return (
    <Stack spacing={1.5} component="section" aria-label={heading ?? "Certificate"}>
      <Alert severity={status.severity} role="status">
        {status.text}
      </Alert>
      <UnreadableExtensionsAlert extensions={info.extensions} />
      <Box sx={{ display: "grid", gap: 1.5, gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" } }}>
        <DetailSection title="Subject" rows={nameRows(info.subject)} />
        <DetailSection
          title="Issuer"
          rows={[...nameRows(info.issuer), ...(info.selfSigned ? [{ label: "Note", value: "Self-signed: the subject and issuer are the same." }] : [])]}
        />
      </Box>
      <DetailSection
        title="Details"
        rows={[
          { label: "Valid from", value: info.notBefore.toUTCString() },
          { label: "Valid until", value: info.notAfter.toUTCString() },
          { label: "Version", value: `v${info.version}` },
          { label: "Serial number", value: info.serialHex, mono: true },
          { label: "Signature algorithm", value: info.signatureAlgorithm },
          { label: "Public key", value: keyText(info.publicKey) },
        ]}
      />
      <DetailSection title="Subject alternative names" rows={sanRows} />
      <DetailSection title="Usage" rows={usage} />
      <DetailSection
        title="Fingerprints"
        copyable
        rows={[
          { label: "SHA-256", value: sha256, mono: true },
          { label: "SHA-1", value: sha1, mono: true },
        ]}
      />
      <DetailSection
        title="Other extensions"
        rows={others.map((e) => ({
          label: `${e.name}${e.critical ? " (critical)" : ""}`,
          value: e.unreadable ? UNREADABLE_VALUE : e.details.length ? e.details : "Present",
          mono: !e.unreadable && e.details.length > 0,
        }))}
      />
    </Stack>
  );
}
