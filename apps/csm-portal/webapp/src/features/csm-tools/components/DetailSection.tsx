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

import { Box, Paper, Typography } from "@wso2/oxygen-ui";
import type { JSX } from "react";
import CopyButton from "@features/csm-tools/components/CopyButton";

export interface DetailRow {
  label: string;
  /** One value, or several shown one per line. */
  value: string | string[];
  mono?: boolean;
}

interface DetailSectionProps {
  title: string;
  rows: DetailRow[];
  /** Shows a copy button on every row's first value. */
  copyable?: boolean;
}

/** A titled list of label and value pairs (a description list, so a screen reader pairs them). */
export default function DetailSection({ title, rows, copyable }: DetailSectionProps): JSX.Element | null {
  if (rows.length === 0) return null;
  return (
    <Paper variant="outlined" sx={{ minWidth: 0 }}>
      <Typography
        variant="subtitle2"
        component="h4"
        sx={{ px: 1.5, py: 0.75, bgcolor: "action.hover", borderBottom: 1, borderColor: "divider" }}
      >
        {title}
      </Typography>
      <Box component="dl" sx={{ m: 0, p: 1.5, display: "grid", gridTemplateColumns: "minmax(110px, 160px) 1fr", columnGap: 2, rowGap: 0.75 }}>
        {rows.map((row) => {
          const values = Array.isArray(row.value) ? row.value : [row.value];
          return (
            <Box key={row.label} sx={{ display: "contents" }}>
              <Typography component="dt" variant="caption" color="text.secondary" sx={{ fontWeight: 600, pt: 0.25 }}>
                {row.label}
              </Typography>
              <Box component="dd" sx={{ m: 0, minWidth: 0, display: "flex", alignItems: "flex-start", gap: 1 }}>
                <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                  {values.map((value, index) => (
                    <Typography
                      key={`${index}-${value}`}
                      variant="body2"
                      sx={{ fontFamily: row.mono ? "monospace" : undefined, wordBreak: "break-word" }}
                    >
                      {value}
                    </Typography>
                  ))}
                </Box>
                {copyable && (
                  <Box sx={{ flexShrink: 0, whiteSpace: "nowrap" }}>
                    <CopyButton label={`Copy ${row.label}`} text={values[0]} variant="text" />
                  </Box>
                )}
              </Box>
            </Box>
          );
        })}
      </Box>
    </Paper>
  );
}
