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

/** Reads a chosen file's bytes in this browser, refusing anything over `maxBytes`. The file goes nowhere else. */
export async function readFileBytes(file: Blob, maxBytes: number): Promise<ToolResult<Uint8Array>> {
  if (file.size > maxBytes) return fail(`That file is larger than ${Math.round(maxBytes / 1024 / 1024) || 1} MB, which is too big for this tool.`);
  try {
    if (typeof file.arrayBuffer === "function") return ok(new Uint8Array(await file.arrayBuffer()));
    return ok(
      await new Promise<Uint8Array>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(file);
      }),
    );
  } catch {
    return fail("The file could not be read.");
  }
}

/** File bytes as PEM text when they already are text, else as PEM text of the given label, so one box holds either. */
export function bytesAsPemText(bytes: Uint8Array, label: string, toPem: (der: Uint8Array, label: string) => string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 64));
  return head.includes("-----BEGIN") ? new TextDecoder().decode(bytes) : toPem(bytes, label);
}
