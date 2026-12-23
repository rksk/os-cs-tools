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

import { Alert, AlertTitle, Box, Button, MenuItem, Stack, TextField } from "@wso2/oxygen-ui";
import { useRef, useState, type ChangeEvent, type JSX } from "react";
import CopyButton from "@features/csm-tools/components/CopyButton";
import ToolPanel from "@features/csm-tools/components/ToolPanel";
import ToolTextField from "@features/csm-tools/components/ToolTextField";
import { CSR_KEY_OPTIONS, generateCsr, type CsrHash, type CsrKey, type CsrOptions, type GeneratedCsr } from "@features/csm-tools/utils/csr";

const EMPTY = {
  commonName: "",
  organization: "",
  organizationalUnit: "",
  locality: "",
  state: "",
  country: "",
  email: "",
  sans: "",
};

type FieldName = keyof typeof EMPTY;

const FIELDS: ReadonlyArray<{ name: Exclude<FieldName, "sans">; label: string; placeholder: string; required?: boolean }> = [
  { name: "commonName", label: "Common name (CN)", placeholder: "www.example.test", required: true },
  { name: "organization", label: "Organization (O)", placeholder: "Example Org" },
  { name: "organizationalUnit", label: "Organizational unit (OU)", placeholder: "Example Unit" },
  { name: "locality", label: "Locality (L)", placeholder: "Example City" },
  { name: "state", label: "State or province (ST)", placeholder: "Example State" },
  { name: "country", label: "Country (C)", placeholder: "US" },
  { name: "email", label: "Email", placeholder: "jane.doe@example.com" },
];

export default function CsrGeneratorTool(): JSX.Element {
  const [form, setForm] = useState(EMPTY);
  const [key, setKey] = useState<CsrKey>("rsa-2048");
  const [hash, setHash] = useState<CsrHash>("SHA-256");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The private key lives in this state and nowhere else: not stored, not sent, not logged.
  const [generated, setGenerated] = useState<GeneratedCsr | null>(null);
  const run = useRef(0);

  const set = (name: FieldName, value: string): void => setForm((current) => ({ ...current, [name]: value }));

  const generate = async (): Promise<void> => {
    const id = ++run.current;
    setBusy(true);
    setError("");
    setGenerated(null);
    const options: CsrOptions = {
      ...form,
      subjectAltNames: form.sans.split(/[\n,]/),
      key,
      hash,
    };
    const result = await generateCsr(options);
    if (id !== run.current) return;
    setBusy(false);
    if (result.ok) setGenerated(result.value);
    else setError(result.error);
  };

  const clear = (): void => {
    run.current++;
    setForm(EMPTY);
    setGenerated(null);
    setError("");
    setBusy(false);
  };

  return (
    <ToolPanel
      title="CSR Generator"
      description="Makes a new key pair and a PKCS#10 certificate signing request in this browser (Web Crypto). Nothing is uploaded, stored or logged."
    >
      <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" } }}>
        {FIELDS.map((field) => (
          <TextField
            key={field.name}
            label={field.label}
            required={field.required}
            value={form[field.name]}
            placeholder={field.placeholder}
            onChange={(e: ChangeEvent<HTMLInputElement>) => set(field.name, e.target.value)}
            slotProps={{ htmlInput: { spellCheck: false, autoComplete: "off" } }}
          />
        ))}
        <TextField
          select
          label="Key type"
          value={key}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setKey(e.target.value as CsrKey)}
        >
          {CSR_KEY_OPTIONS.map((option) => (
            <MenuItem key={option.value} value={option.value}>
              {option.label}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          select
          label="Signature hash"
          value={hash}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setHash(e.target.value as CsrHash)}
        >
          {(["SHA-256", "SHA-384", "SHA-512"] as const).map((h) => (
            <MenuItem key={h} value={h}>
              {h}
            </MenuItem>
          ))}
        </TextField>
      </Box>
      <TextField
        label="Subject alternative names"
        value={form.sans}
        onChange={(e: ChangeEvent<HTMLInputElement>) => set("sans", e.target.value)}
        multiline
        minRows={2}
        placeholder={"www.example.test, example.test\n192.0.2.10"}
        helperText="DNS names, IP addresses, e-mail addresses or URIs, separated by commas or new lines."
        slotProps={{ htmlInput: { spellCheck: false, autoComplete: "off" } }}
      />
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Button variant="contained" disabled={busy} onClick={() => void generate()}>
          {busy ? "Generating..." : "Generate CSR"}
        </Button>
        <Box sx={{ flexGrow: 1 }} />
        <Button size="small" color="error" variant="text" onClick={clear}>
          Clear
        </Button>
      </Box>
      {error && (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      )}
      {generated && (
        <Stack spacing={2} aria-label="Generated request and key">
          <ToolTextField label="Certificate signing request (PEM)" value={generated.csrPem} readOnly minRows={6} maxRows={12} />
          <Box>
            <CopyButton label="Copy CSR" text={generated.csrPem} />
          </Box>
          <Alert severity="warning">
            <AlertTitle>Private key: copy it now</AlertTitle>
            This private key exists only in this browser tab. It is not stored, not sent anywhere and cannot be recovered: it is gone when you
            press Clear, generate again or leave this page. Anyone who has it can impersonate the certificate, so keep it secret.
          </Alert>
          <ToolTextField label="Private key (PKCS#8 PEM)" value={generated.privateKeyPem} readOnly minRows={6} maxRows={12} />
          <Box>
            <CopyButton label="Copy private key" text={generated.privateKeyPem} />
          </Box>
        </Stack>
      )}
    </ToolPanel>
  );
}
