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

import { Alert, Box, Button, Stack } from "@wso2/oxygen-ui";
import type { JSX } from "react";
import DetailSection from "@features/csm-tools/components/DetailSection";
import { keyText, nameRows } from "@features/csm-tools/utils/certView";
import UnreadableExtensionsAlert, { UNREADABLE_VALUE } from "@features/csm-tools/components/UnreadableExtensionsAlert";
import ToolPanel from "@features/csm-tools/components/ToolPanel";
import ToolTextField from "@features/csm-tools/components/ToolTextField";
import { useAsyncTransform } from "@features/csm-tools/hooks/useAsyncTransform";
import { decodeCsr, type CsrInfo } from "@features/csm-tools/utils/csr";
import type { ToolResult } from "@features/csm-tools/utils/result";

const convert = (text: string): Promise<ToolResult<CsrInfo>> => decodeCsr(text);

function signatureRow(csr: CsrInfo): { label: string; value: string } {
  const state = csr.signatureValid === null ? "not checked (algorithm not supported here)" : csr.signatureValid ? "valid: the request was signed by the key it contains" : "INVALID: the request does not match its signature";
  return { label: "Self-signature", value: state };
}

export default function CsrDecoderTool(): JSX.Element {
  const { input, result, setInput } = useAsyncTransform(convert);
  const csr = result?.ok ? result.value : null;

  return (
    <ToolPanel
      title="CSR Decoder"
      description="Reads a PKCS#10 certificate signing request (PEM or Base64 DER): subject, subject alternative names, public key, signature algorithm and fingerprint, and checks the request's own signature."
      localOnly
    >
      <ToolTextField
        label="Certificate request (PEM or Base64 DER)"
        value={input}
        onChange={setInput}
        placeholder={"-----BEGIN CERTIFICATE REQUEST-----\n...\n-----END CERTIFICATE REQUEST-----"}
        error={result !== null && !result.ok}
        minRows={6}
        maxRows={14}
      />
      {result && !result.ok && (
        <Alert severity="error" role="alert">
          {result.error}
        </Alert>
      )}
      {csr && (
        <Stack spacing={1.5} component="section" aria-label="Decoded request">
          {csr.signatureValid === false && (
            <Alert severity="error">The request's signature does not verify: its content may have been altered.</Alert>
          )}
          <UnreadableExtensionsAlert extensions={csr.requestedExtensions} />
          <DetailSection title="Subject" rows={nameRows(csr.subject)} />
          <DetailSection
            title="Subject alternative names"
            rows={
              csr.requestedExtensions.some((e) => e.oid === "2.5.29.17" && e.unreadable)
                ? [{ label: "Names", value: UNREADABLE_VALUE }]
                : csr.subjectAltNames.length
                  ? [{ label: `Names (${csr.subjectAltNames.length})`, value: csr.subjectAltNames, mono: true }]
                  : []
            }
          />
          <DetailSection
            title="Details"
            rows={[
              { label: "Public key", value: keyText(csr.publicKey) },
              { label: "Signature algorithm", value: csr.signatureAlgorithm },
              signatureRow(csr),
              { label: "Version", value: `v${csr.version}` },
            ]}
          />
          <DetailSection
            title="Requested extensions"
            rows={csr.requestedExtensions
              .filter((e) => e.oid !== "2.5.29.17")
              .map((e) => ({
                label: e.name,
                value: e.unreadable ? UNREADABLE_VALUE : e.details.length ? e.details : "Present",
                mono: !e.unreadable && e.details.length > 0,
              }))}
          />
          {csr.otherAttributeOids.length > 0 && (
            <DetailSection
              title="Other request attributes"
              rows={[{ label: "Not interpreted by this tool", value: csr.otherAttributeOids, mono: true }]}
            />
          )}
          <DetailSection title="Fingerprint" copyable rows={[{ label: "SHA-256", value: csr.sha256, mono: true }]} />
        </Stack>
      )}
      <Box>
        <Button size="small" color="error" variant="text" disabled={!input} onClick={() => setInput("")}>
          Clear
        </Button>
      </Box>
    </ToolPanel>
  );
}
