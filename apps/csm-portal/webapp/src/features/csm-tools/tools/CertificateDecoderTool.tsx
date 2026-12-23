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
import { useState, type JSX } from "react";
import CertificateDetails from "@features/csm-tools/components/CertificateDetails";
import FileDropZone from "@features/csm-tools/components/FileDropZone";
import ToolPanel from "@features/csm-tools/components/ToolPanel";
import ToolTextField from "@features/csm-tools/components/ToolTextField";
import { useAsyncTransform } from "@features/csm-tools/hooks/useAsyncTransform";
import { toPem } from "@features/csm-tools/utils/asn1";
import { bytesAsPemText, readFileBytes } from "@features/csm-tools/utils/files";
import { ok, type ToolResult } from "@features/csm-tools/utils/result";
import { decodeCertificates, type DecodedCertificate } from "@features/csm-tools/utils/x509";

const MAX_FILE_BYTES = 1024 * 1024;

interface Decoded {
  certificates: DecodedCertificate[];
  /** When the text was decoded: the validity banner is judged against this. */
  at: Date;
}

async function decode(text: string): Promise<ToolResult<Decoded>> {
  const result = await decodeCertificates(text);
  return result.ok ? ok({ certificates: result.value, at: new Date() }) : result;
}

export default function CertificateDecoderTool(): JSX.Element {
  const { input, result, setInput } = useAsyncTransform(decode);
  const [fileError, setFileError] = useState("");

  const onFile = async (file: File): Promise<void> => {
    setFileError("");
    const bytes = await readFileBytes(file, MAX_FILE_BYTES);
    if (!bytes.ok) {
      setFileError(bytes.error);
      return;
    }
    setInput(bytesAsPemText(bytes.value, "CERTIFICATE", toPem));
  };

  const decoded = result?.ok ? result.value : null;
  const error = fileError || (result && !result.ok ? result.error : "");

  return (
    <ToolPanel
      title="Certificate Decoder"
      description="Reads a public X.509 certificate (PEM, Base64 DER, or a .cer / .crt / .der / .pem file) and shows its subject, issuer, validity, keys, names, usage and fingerprints. Public certificates only: a private key is refused. The dates are checked; the signature and chain are not."
      localOnly
    >
      <ToolTextField
        label="Certificate (PEM or Base64 DER)"
        value={input}
        onChange={(value) => {
          setFileError("");
          setInput(value);
        }}
        placeholder={"-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"}
        error={Boolean(error)}
        minRows={6}
        maxRows={14}
      />
      <FileDropZone
        prompt="Or drop a certificate file here"
        hint=".cer, .crt, .der or .pem. The file is read in this browser and never uploaded."
        buttonLabel="Choose file"
        inputLabel="Choose certificate file"
        accept=".cer,.crt,.der,.pem,.cert"
        onFile={(file) => void onFile(file)}
      />
      {error && (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      )}
      {decoded && (
        <Stack spacing={2}>
          {decoded.certificates.map((certificate, index) => (
            <CertificateDetails
              key={certificate.sha256}
              certificate={certificate}
              now={decoded.at}
              heading={decoded.certificates.length > 1 ? `Certificate ${index + 1} of ${decoded.certificates.length}` : "Certificate"}
            />
          ))}
        </Stack>
      )}
      <Box>
        <Button
          size="small"
          color="error"
          variant="text"
          disabled={!input && !fileError}
          onClick={() => {
            setFileError("");
            setInput("");
          }}
        >
          Clear
        </Button>
      </Box>
    </ToolPanel>
  );
}
