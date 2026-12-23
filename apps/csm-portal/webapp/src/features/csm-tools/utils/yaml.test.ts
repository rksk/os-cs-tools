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

import { describe, expect, it } from "vitest";
import { jsonToYaml, parseYaml, reindentYaml, yamlEqual, yamlToJson, YamlError } from "./yaml";

// The expected JSON below was produced by an independent YAML reader (PyYAML)
// when the test was written, so the parser is checked against something other
// than itself.
const SAMPLE = `# Example service configuration
apiVersion: v1
kind: ConfigMap
metadata:
    name: example-config   # inline comment
    labels: {app: example, tier: "backend", empty: {}}
data:
    greeting: "Hello, \\"Jane\\"\\tTab\\u00e9"
    single: 'It''s fine'
    port: 8080
    ratio: 0.5
    enabled: true
    nothing:
    tilde: ~
    version: "1.10"
    url: http://example.test:8080/path?x=1#frag
    hash-in-word: a#b
    list-flow: [1, two, "three", [4, 5], {six: 6}]
    literal: |
        line one
          indented line
        line three
    folded: >-
        folded text
        continues here

        new paragraph
    keep: |+
        kept

items:
- name: first
  values:
  - 1
  - 2
- name: second
  nested:
      - - a
        - b
      - - c
  mapping:
      deep:
          deeper: x
-   spaced: item
    other: 2
- plain scalar item
- ""
-
  late: block
`;

const SAMPLE_JSON = `{"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "example-config", "labels": {"app": "example", "tier": "backend", "empty": {}}}, "data": {"greeting": "Hello, \\"Jane\\"\\tTab\\u00e9", "single": "It's fine", "port": 8080, "ratio": 0.5, "enabled": true, "nothing": null, "tilde": null, "version": "1.10", "url": "http://example.test:8080/path?x=1#frag", "hash-in-word": "a#b", "list-flow": [1, "two", "three", [4, 5], {"six": 6}], "literal": "line one\\n  indented line\\nline three\\n", "folded": "folded text continues here\\nnew paragraph", "keep": "kept\\n\\n"}, "items": [{"name": "first", "values": [1, 2]}, {"name": "second", "nested": [["a", "b"], ["c"]], "mapping": {"deep": {"deeper": "x"}}}, {"spaced": "item", "other": 2}, "plain scalar item", "", {"late": "block"}]}`;

function errorOf(text: string): string {
  try {
    parseYaml(text);
  } catch (error) {
    if (error instanceof YamlError) return error.message;
    throw error;
  }
  return "";
}

describe("parseYaml", () => {
  it("reads a realistic file the same way an independent reader does", () => {
    const { documents } = parseYaml(SAMPLE);
    expect(documents).toHaveLength(1);
    expect(JSON.parse(JSON.stringify(documents[0]))).toEqual(JSON.parse(SAMPLE_JSON));
  });

  it("reads several documents", () => {
    const { documents } = parseYaml("---\ndoc: one\nlist:\n  - x\n...\n---\ndoc: two\n");
    expect(JSON.parse(JSON.stringify(documents))).toEqual([{ doc: "one", list: ["x"] }, { doc: "two" }]);
  });

  it("resolves YAML 1.2 core types and keeps yes/no as text", () => {
    const { documents } = parseYaml("a: 0x1F\nb: 0o17\nc: -12\nd: 1e3\ne: .inf\nf: yes\ng: 2024-01-31\nh: 007\ni: Null\nj: .5");
    expect(JSON.parse(JSON.stringify({ ...(documents[0] as object), e: 0 }))).toEqual({ a: 31, b: 15, c: -12, d: 1000, e: 0, f: "yes", g: "2024-01-31", h: 7, i: null, j: 0.5 });
  });

  it("names the line of what it does not support", () => {
    expect(errorOf("a: &x 1")).toBe("Line 1: Anchors and aliases are not supported.");
    expect(errorOf("a: 1\nb: *x")).toBe("Line 2: Anchors and aliases are not supported.");
    expect(errorOf("a: !!str 1")).toBe("Line 1: Tags are not supported.");
    expect(errorOf("? a\n: b")).toMatch(/^Line 1: Complex/);
    expect(errorOf("%YAML 1.2\n---\na: 1")).toMatch(/^Line 1: Directives/);
    expect(errorOf("a: [1, 2\n  , 3]")).toMatch(/^Line 1: A flow collection is not closed/);
    expect(errorOf('a: "never closed')).toMatch(/^Line 1: A quoted string is not closed/);
    expect(errorOf("a: first\n  second")).toMatch(/^Line 2: Unexpected indentation after a value/);
    expect(errorOf("a:\n\tb: 1")).toBe("Line 2: Tabs cannot be used for indentation.");
  });

  it("reports malformed structure and duplicates", () => {
    expect(errorOf("a: 1\na: 2")).toBe('Line 2: Duplicate key "a".');
    expect(errorOf("{a: 1, a: 2}")).toBe('Line 1: Duplicate key "a".');
    expect(errorOf("a: 1\n  b: 2")).toMatch(/^Line 2: Unexpected indentation/);
    expect(errorOf("a: 1\n- b")).toMatch(/^Line 2: A sequence item cannot follow/);
    expect(errorOf("a: 1\nnot a pair")).toBe('Line 2: Expected "key: value".');
    expect(errorOf("a: b: c")).toMatch(/^Line 1: Unexpected ':'/);
    expect(errorOf("a: 12345678901234567890")).toMatch(/^Line 1: The integer 12345678901234567890 is too large/);
    expect(errorOf("a: @x")).toMatch(/cannot start with "@"/);
  });

  it("accepts empty input and comment-only input as no data", () => {
    expect(parseYaml("").documents).toEqual([]);
    expect(parseYaml("# nothing\n\n").documents).toEqual([]);
  });
});

describe("yamlToJson", () => {
  it("writes JSON with the chosen indent, an array for several documents, and refuses NaN", () => {
    expect(yamlToJson("a: [1, 2]\nb: {c: d}", 2)).toBe('{\n  "a": [\n    1,\n    2\n  ],\n  "b": {\n    "c": "d"\n  }\n}');
    expect(yamlToJson("a: 1\n---\na: 2", 0)).toBe('[{"a":1},{"a":2}]');
    expect(yamlToJson("", 2)).toBe("null");
    expect(() => yamlToJson("a: .nan", 2)).toThrow(/NaN and Infinity/);
  });
});

describe("reindentYaml", () => {
  const MESSY = [
    "# top comment",
    "server:",
    "    host: example.test   ",
    "    ports:",
    "    - 80",
    "    - 443",
    "    # about tls",
    "    tls:",
    "          enabled: true",
    "    script: |",
    "        echo one",
    "          echo two",
    "users:",
    "-   name: jane",
    "    roles: [admin]",
    "-   name: sam",
    "    roles:",
    "        - viewer",
    "    - - nested",
    "# trailing comment",
    "",
  ].join("\n");

  it("re-indents to two spaces, keeping comments and removing trailing spaces", () => {
    const fixable = MESSY.replace("    - - nested\n", "");
    expect(reindentYaml(fixable, 2)).toBe(
      [
        "# top comment",
        "server:",
        "  host: example.test",
        "  ports:",
        "    - 80",
        "    - 443",
        "  # about tls",
        "  tls:",
        "    enabled: true",
        "  script: |",
        "    echo one",
        "      echo two",
        "users:",
        "  - name: jane",
        "    roles: [admin]",
        "  - name: sam",
        "    roles:",
        "      - viewer",
        "# trailing comment",
        "",
      ].join("\n"),
    );
  });

  it("keeps the data identical for the sample, at two and four spaces", () => {
    for (const size of [2, 4]) {
      const out = reindentYaml(SAMPLE, size);
      expect(yamlEqual(parseYaml(out).documents[0], parseYaml(SAMPLE).documents[0])).toBe(true);
    }
    expect(reindentYaml("a:\n    b:\n        - c\n", 4)).toBe("a:\n    b:\n        - c\n");
  });

  it("keeps document markers and several documents", () => {
    const out = reindentYaml("---\na:\n      b: 1\n---\nc: 2\n", 2);
    expect(out).toBe("---\na:\n  b: 1\n---\nc: 2\n");
  });

  it("refuses what it cannot read instead of guessing", () => {
    expect(() => reindentYaml("a: &x 1\nb: *x", 2)).toThrow(/Anchors and aliases/);
  });
});

describe("jsonToYaml", () => {
  it("writes block YAML that reads back to the same data", () => {
    const value = {
      name: "example",
      count: 3,
      ratio: 0.25,
      big: 1e21,
      on: true,
      nothing: null,
      empty: {},
      none: [],
      tricky: ["yes", "null", "007", "1.0", "a: b", "# c", " lead", "trail ", "- dash", "", "2024-01-31", "line\nbreak", "tab\there", "q\"uote", "it's", "[x]", "{y}", "@at", "100%", "é"],
      "key with: colon": { "": 1, nested: [[1, 2], [], { a: [{ b: 1 }] }] },
      list: [{ a: 1, b: { c: 2 } }, [3, [4]], "x"],
    };
    for (const size of [2, 4]) {
      const yaml = jsonToYaml(JSON.stringify(value), size);
      expect(JSON.parse(JSON.stringify(parseYaml(yaml).documents[0]))).toEqual(value);
    }
  });

  it("matches the expected layout and handles scalars and bad JSON", () => {
    expect(jsonToYaml('{"a":{"b":[1,{"c":"d"}]},"e":"f"}', 2)).toBe("a:\n  b:\n    - 1\n    - c: d\ne: f");
    expect(jsonToYaml('"text"', 2)).toBe("text");
    expect(jsonToYaml("[]", 2)).toBe("[]");
    expect(jsonToYaml("12", 2)).toBe("12");
    expect(() => jsonToYaml("{bad", 2)).toThrow(SyntaxError);
  });
});
