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

import { MenuItem, TextField, ToggleButton, ToggleButtonGroup, Typography } from "@wso2/oxygen-ui";
import { useCallback, useState, type ChangeEvent, type JSX } from "react";
import IoTool from "@features/csm-tools/components/IoTool";
import ToolPanel from "@features/csm-tools/components/ToolPanel";
import { fail, ok, type ToolResult } from "@features/csm-tools/utils/result";
import { jsonToYaml, parseYaml, reindentYaml, yamlToJson, YamlError, type YamlValue } from "@features/csm-tools/utils/yaml";

type Mode = "validate" | "beautify" | "to-json" | "from-json";

const MODE_LABELS: Record<Mode, string> = {
  validate: "Validate",
  beautify: "Beautify",
  "to-json": "YAML to JSON",
  "from-json": "JSON to YAML",
};

function describeDocument(value: YamlValue): string {
  if (Array.isArray(value)) return `a list of ${value.length}`;
  if (value !== null && typeof value === "object") return `a mapping with ${Object.keys(value).length} key${Object.keys(value).length === 1 ? "" : "s"}`;
  return "a single value";
}

function run(mode: Mode, indent: number, input: string): ToolResult {
  try {
    switch (mode) {
      case "validate": {
        const { documents } = parseYaml(input);
        if (documents.length === 0) return ok("Valid YAML, but it holds no data.");
        return ok(
          `Valid YAML: ${documents.length} document${documents.length === 1 ? "" : "s"}.\n` +
            documents.map((d, i) => `${documents.length > 1 ? `Document ${i + 1}: ` : "Top level: "}${describeDocument(d)}`).join("\n"),
        );
      }
      case "beautify":
        return ok(reindentYaml(input, indent));
      case "to-json":
        return ok(yamlToJson(input, indent));
      default:
        return ok(jsonToYaml(input, indent));
    }
  } catch (error) {
    if (error instanceof YamlError) return fail(error.message);
    if (error instanceof SyntaxError) return fail(`Invalid JSON: ${error.message}`);
    return fail("Could not process the input.");
  }
}

export default function YamlTool(): JSX.Element {
  const [mode, setMode] = useState<Mode>("validate");
  const [indent, setIndent] = useState(2);
  const transform = useCallback((input: string) => run(mode, indent, input), [mode, indent]);
  const fromJson = mode === "from-json";

  return (
    <ToolPanel
      title="YAML Linter / Formatter"
      description="Checks YAML, re-indents it, or converts it to and from JSON. Block-style YAML (configuration files, manifests) is read exactly; anchors, tags, multi-line scalars and multi-line flow collections are reported with their line instead of being guessed at."
    >
      <IoTool
        inputLabel={fromJson ? "Input (JSON)" : "Input (YAML)"}
        outputLabel={mode === "validate" ? "Result" : fromJson || mode === "beautify" ? "Output (YAML)" : "Output (JSON)"}
        inputPlaceholder={fromJson ? "Paste JSON here" : "Paste YAML here"}
        outputPlaceholder="The result appears here"
        transform={transform}
        controls={
          <>
            <ToggleButtonGroup
              size="small"
              exclusive
              value={mode}
              aria-label="What to do"
              onChange={(_, next: Mode | null) => {
                if (next) setMode(next);
              }}
            >
              {(Object.keys(MODE_LABELS) as Mode[]).map((m) => (
                <ToggleButton key={m} value={m}>
                  {MODE_LABELS[m]}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
            {mode !== "validate" && (
              <TextField
                select
                label="Indent"
                value={indent}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setIndent(Number(e.target.value))}
                sx={{ minWidth: 130 }}
              >
                <MenuItem value={2}>2 spaces</MenuItem>
                <MenuItem value={4}>4 spaces</MenuItem>
              </TextField>
            )}
          </>
        }
      />
      <Typography variant="caption" color="text.secondary">
        Read as YAML 1.2: yes, no, on and off are text, and only true and false are booleans. Beautify changes whitespace only and keeps comments; Validate also reports duplicate keys.
      </Typography>
    </ToolPanel>
  );
}
