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

import { Alert } from "@wso2/oxygen-ui";
import type { JSX } from "react";
import { unreadableExtensions, type ExtensionInfo } from "@features/csm-tools/utils/x509";

export const UNREADABLE_VALUE = "This extension could not be decoded.";

/** A visible warning naming every extension that was present but could not be decoded. */
export default function UnreadableExtensionsAlert({ extensions }: { extensions: ExtensionInfo[] }): JSX.Element | null {
  const broken = unreadableExtensions(extensions);
  if (broken.length === 0) return null;
  return (
    <Alert severity="warning" role="alert">
      {`${broken.length === 1 ? "One extension" : `${broken.length} extensions`} could not be decoded: ${broken
        .map((e) => e.name)
        .join(", ")}. What is shown for them is missing or incomplete, so do not rely on it.`}
    </Alert>
  );
}
