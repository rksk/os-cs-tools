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

import { Alert, Box, Button, Chip, TextField, Typography } from "@wso2/oxygen-ui";
import { useEffect, useRef, useState, type ChangeEvent, type JSX } from "react";
import CertificateDetails from "@features/csm-tools/components/CertificateDetails";
import FileDropZone from "@features/csm-tools/components/FileDropZone";
import ToolPanel from "@features/csm-tools/components/ToolPanel";
import { readFileBytes } from "@features/csm-tools/utils/files";
import { MAX_KEYSTORE_BYTES, readKeystore, type KeystoreContents } from "@features/csm-tools/utils/keystore";
import { certificateStatus, decodeCertificates, type DecodedCertificate } from "@features/csm-tools/utils/x509";

interface ViewEntry {
  alias: string;
  kind: "private-key" | "certificate";
  created?: Date;
  certificates: DecodedCertificate[];
}

interface Opened {
  format: KeystoreContents["format"];
  passwordChecked: boolean;
  entries: ViewEntry[];
  at: Date;
}

export default function KeystoreViewerTool(): JSX.Element {
  // The file's bytes and the password stay in this component only. Clearing the tool, and leaving the page, wipe the buffer.
  const bytes = useRef<Uint8Array | null>(null);
  const [fileName, setFileName] = useState("");
  const [password, setPassword] = useState("");
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);

  // Every onFile, open, clear and unmount starts a new run. A run that finds it is no longer current stops
  // publishing, and the controller stops a long key derivation that is still going.
  const run = useRef(0);
  const controller = useRef<AbortController | null>(null);

  const wipe = (): void => {
    bytes.current?.fill(0);
    bytes.current = null;
  };

  /** Invalidates every run in flight and returns the new run's id. */
  const startRun = (): number => {
    controller.current?.abort();
    controller.current = null;
    run.current += 1;
    return run.current;
  };

  useEffect(
    () => () => {
      run.current += 1;
      controller.current?.abort();
      controller.current = null;
      bytes.current?.fill(0);
      bytes.current = null;
    },
    [],
  );

  const onFile = async (file: File): Promise<void> => {
    const id = startRun();
    wipe();
    setOpened(null);
    setError("");
    setBusy(false);
    setReading(true);
    const read = await readFileBytes(file, MAX_KEYSTORE_BYTES);
    if (id !== run.current) {
      // Replaced, cleared or unmounted while reading: the bytes that just arrived are not kept.
      if (read.ok) read.value.fill(0);
      return;
    }
    setReading(false);
    if (!read.ok) {
      setFileName("");
      setError(read.error);
      return;
    }
    bytes.current = read.value;
    setFileName(file.name);
  };

  const open = async (): Promise<void> => {
    const data = bytes.current;
    if (!data) return;
    const id = startRun();
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    setOpened(null);
    const result = await readKeystore(data, password, abort.signal);
    if (id !== run.current) return;
    if (!result.ok) {
      setBusy(false);
      setError(result.error);
      return;
    }
    const entries: ViewEntry[] = [];
    for (const entry of result.value.entries) {
      const certificates: DecodedCertificate[] = [];
      for (const der of entry.certificates) {
        const decoded = await decodeCertificates(der);
        if (id !== run.current) return;
        if (decoded.ok) certificates.push(...decoded.value);
        else {
          setBusy(false);
          setError(`The entry "${entry.alias}" holds a certificate that could not be read: ${decoded.error}`);
          return;
        }
      }
      entries.push({ alias: entry.alias, kind: entry.kind, created: entry.created, certificates });
    }
    setBusy(false);
    setOpened({ format: result.value.format, passwordChecked: result.value.passwordChecked, entries, at: new Date() });
  };

  const clear = (): void => {
    startRun();
    wipe();
    setFileName("");
    setPassword("");
    setOpened(null);
    setError("");
    setBusy(false);
    setReading(false);
  };

  const keys = opened?.entries.filter((e) => e.kind === "private-key").length ?? 0;
  const certCount = opened?.entries.reduce((n, e) => n + e.certificates.length, 0) ?? 0;

  return (
    <ToolPanel
      title="Keystore / Truststore Viewer"
      description="Lists the aliases and certificates in a JKS or PKCS#12 (.p12, .pfx) file, opened in this browser. Private keys are never decrypted or shown: a key entry lists only its alias and certificate chain. The password and the file stay in this tab and are wiped on Clear."
      localOnly
    >
      <FileDropZone
        prompt={fileName ? `Selected: ${fileName}` : "Drop a keystore file here"}
        hint=".jks, .keystore, .p12 or .pfx, up to 10 MB. It is read in this browser and never uploaded."
        buttonLabel={fileName ? "Choose another file" : "Choose file"}
        inputLabel="Choose keystore file"
        accept=".jks,.keystore,.truststore,.p12,.pfx"
        onFile={(file) => void onFile(file)}
      />
      <Box component="form" onSubmit={(e) => { e.preventDefault(); void open(); }} sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "flex-start" }}>
        <TextField
          label="Store password"
          type="password"
          value={password}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setPassword(e.target.value)}
          helperText="Leave empty for a JKS truststore with no password."
          slotProps={{ htmlInput: { autoComplete: "new-password", spellCheck: false } }}
          sx={{ minWidth: 260 }}
        />
        <Button type="submit" variant="contained" disabled={!fileName || busy} sx={{ mt: 1 }}>
          {busy ? "Opening..." : "Open keystore"}
        </Button>
        <Button size="small" color="error" variant="text" disabled={!fileName && !password && !opened && !error && !reading} onClick={clear} sx={{ mt: 1 }}>
          Clear
        </Button>
      </Box>
      {error && (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      )}
      {opened && (
        <Box component="section" aria-label="Keystore contents" sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Typography role="status">
            {opened.format} keystore: {opened.entries.length} entr{opened.entries.length === 1 ? "y" : "ies"}, {certCount} certificate
            {certCount === 1 ? "" : "s"}
            {keys ? `, ${keys} private key${keys === 1 ? "" : "s"} (not shown)` : ""}.
          </Typography>
          {!opened.passwordChecked && (
            <Alert severity="info" role="status">
              No password was checked: the contents are listed as they are in the file.
            </Alert>
          )}
          {opened.entries.map((entry, index) => (
            <Box key={`${index}-${entry.alias}`} component="section" aria-label={`Entry ${entry.alias}`} sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 1.5 }}>
              <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap", mb: 1 }}>
                <Chip size="small" color={entry.kind === "private-key" ? "warning" : "default"} label={entry.kind === "private-key" ? "Private key entry" : "Certificate"} />
                <Typography component="h3" variant="subtitle1" sx={{ fontFamily: "monospace", fontWeight: 600 }}>
                  {entry.alias}
                </Typography>
                {entry.created && (
                  <Typography variant="caption" color="text.secondary">
                    Created {entry.created.toUTCString()}
                  </Typography>
                )}
              </Box>
              {entry.certificates.length === 0 && (
                <Typography variant="body2" color="text.secondary">
                  No certificate is stored with this entry.
                </Typography>
              )}
              {entry.certificates.map((certificate, i) => {
                const commonName = certificate.info.subject.find((a) => a.name === "CN")?.value ?? certificate.info.subjectText;
                const status = certificateStatus(certificate.info, opened.at);
                return (
                  <Box component="details" key={certificate.sha256 + i} sx={{ mt: 0.5 }}>
                    <Box component="summary" sx={{ cursor: "pointer", py: 0.5 }}>
                      {entry.certificates.length > 1 ? `Certificate ${i + 1}: ` : ""}
                      {commonName}
                      {certificate.info.extensions.some((e) => e.unreadable) && (
                        <Typography component="span" variant="caption" color="warning.main" sx={{ ml: 1 }}>
                          (some extensions could not be decoded)
                        </Typography>
                      )}
                      <Typography component="span" variant="caption" color={status === "valid" ? "text.secondary" : "error"} sx={{ ml: 1 }}>
                        {status === "valid" ? `valid until ${certificate.info.notAfter.toISOString().slice(0, 10)}` : status === "expired" ? "expired" : "not valid yet"}
                      </Typography>
                    </Box>
                    <Box sx={{ pt: 1 }}>
                      <CertificateDetails certificate={certificate} now={opened.at} heading={`Certificate in ${entry.alias}`} />
                    </Box>
                  </Box>
                );
              })}
            </Box>
          ))}
        </Box>
      )}
    </ToolPanel>
  );
}
