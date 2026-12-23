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

/**
 * A small, strict YAML reader for the block-style files support work meets
 * (configuration, manifests). It reads the subset below exactly and refuses
 * the rest with the line number, so it never produces output that quietly
 * differs from what the YAML means.
 *
 * Supported: comments, block mappings and sequences, plain / 'single' /
 * "double" quoted scalars on one line, `|` and `>` block scalars (with
 * chomping and an indent digit), flow `[...]` and `{...}` on one line,
 * `---` / `...` document markers, YAML 1.2 core scalar types.
 *
 * Refused with an error: anchors and aliases, tags, `?` keys, directives,
 * multi-line plain / quoted scalars, flow collections that span lines, tabs as
 * indentation, duplicate keys.
 */

export class YamlError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`Line ${line}: ${message}`);
  }
}

export type YamlValue = null | boolean | number | string | YamlValue[] | { [key: string]: YamlValue };

interface Line {
  no: number;
  raw: string;
  indent: number;
  /** The text after the indentation, without trailing spaces. */
  body: string;
  blank: boolean;
  comment: boolean;
  /** "- " prefixes this line's node starts with, once its dashes are consumed. */
  lead: number;
  /** For lines that start with a dash: where the node after the dash begins. */
  virtual: boolean;
}

export interface Parsed {
  documents: YamlValue[];
  /** One output indent per source line, for the re-indenter (undefined: not set by a node). */
  outIndent: Array<number | undefined>;
  /** Lines taken by a block scalar, which the re-indenter must not treat as comments. */
  inScalar: boolean[];
  lines: Line[];
  /** Index of the document each line belongs to is not needed; markers are kept as-is. */
  markers: boolean[];
}

function splitLines(text: string): Line[] {
  return text.split(/\r\n|\n|\r/).map((raw, i) => {
    const indent = /^ */.exec(raw)![0].length;
    const body = raw.slice(indent).replace(/\s+$/, "");
    return { no: i + 1, raw, indent, body, blank: body === "", comment: body.startsWith("#"), lead: 0, virtual: false };
  });
}

const DOC_START = /^---(\s+#.*)?$/;
const DOC_END = /^\.\.\.(\s+#.*)?$/;

/** Plain scalar to its YAML 1.2 core-schema value. */
export function resolvePlain(text: string, line: number): YamlValue {
  if (text === "" || text === "~" || /^(null|Null|NULL)$/.test(text)) return null;
  if (/^(true|True|TRUE)$/.test(text)) return true;
  if (/^(false|False|FALSE)$/.test(text)) return false;
  if (/^[-+]?[0-9]+$/.test(text) || /^0o[0-7]+$/.test(text) || /^0x[0-9a-fA-F]+$/.test(text)) {
    const value = /^0o/.test(text) ? Number.parseInt(text.slice(2), 8) : /^0x/.test(text) ? Number.parseInt(text.slice(2), 16) : Number(text);
    if (!Number.isSafeInteger(value)) throw new YamlError(`The integer ${text} is too large to convert exactly. Quote it to keep it as text.`, line);
    return value;
  }
  if (/^[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?$/.test(text)) return Number(text);
  if (/^[-+]?\.(inf|Inf|INF)$/.test(text)) return text.startsWith("-") ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(text)) return NaN;
  return text;
}

const ESCAPES: Record<string, string> = {
  "0": "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  "\t": "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  N: "\u0085",
  _: "\u00a0",
  L: "\u2028",
  P: "\u2029",
};

interface Token {
  value: YamlValue;
  /** Index just after the scalar in the text. */
  end: number;
}

function readQuoted(text: string, start: number, line: number): Token {
  const quote = text[start];
  let value = "";
  let i = start + 1;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") {
        if (text[i + 1] === "'") {
          value += "'";
          i++;
          continue;
        }
        return { value, end: i + 1 };
      }
      value += c;
    } else {
      if (c === '"') return { value, end: i + 1 };
      if (c === "\\") {
        const next = text[i + 1];
        if (next === undefined) break;
        if (next === "x" || next === "u" || next === "U") {
          const size = next === "x" ? 2 : next === "u" ? 4 : 8;
          const hex = text.slice(i + 2, i + 2 + size);
          if (!new RegExp(`^[0-9a-fA-F]{${size}}$`).test(hex)) throw new YamlError("Invalid escape in a double-quoted string.", line);
          value += String.fromCodePoint(parseInt(hex, 16));
          i += 1 + size;
        } else if (next in ESCAPES) {
          value += ESCAPES[next];
          i++;
        } else {
          throw new YamlError(`Unknown escape \\${next} in a double-quoted string.`, line);
        }
        continue;
      }
      value += c;
    }
  }
  throw new YamlError("A quoted string is not closed on this line. Multi-line quoted strings are not supported.", line);
}

/** A plain scalar's end in block context (": " or " #") or flow context (also , ] }). */
function readPlain(text: string, start: number, flow: boolean): Token & { raw: string } {
  let i = start;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === ":" && (i + 1 === text.length || text[i + 1] === " " || (flow && ",]}".includes(text[i + 1])))) break;
    if (c === "#" && i > start && text[i - 1] === " ") break;
    if (flow && ",[]{}".includes(c)) break;
  }
  const raw = text.slice(start, i).replace(/\s+$/, "");
  return { value: null, raw, end: i };
}

function refuseIndicators(text: string, line: number): void {
  const first = text[0];
  if (first === "&" || first === "*") throw new YamlError("Anchors and aliases are not supported.", line);
  if (first === "!") throw new YamlError("Tags are not supported.", line);
  if (first === "%") throw new YamlError("Directives are not supported.", line);
  if (first === "@" || first === "`") throw new YamlError(`A plain value cannot start with "${first}". Quote it.`, line);
  if (first === "?" && (text.length === 1 || text[1] === " ")) throw new YamlError("Complex (?) keys are not supported.", line);
}

function restIsEmpty(text: string, from: number): boolean {
  const rest = text.slice(from).trim();
  return rest === "" || rest.startsWith("#");
}

function parseFlow(text: string, start: number, line: number): Token {
  let i = start;
  const skip = (): void => {
    while (i < text.length && text[i] === " ") i++;
  };
  const flowEnd = (message: string): YamlError =>
    new YamlError(
      i >= text.length ? "A flow collection is not closed on this line. Multi-line flow collections are not supported." : message,
      line,
    );
  const value = (): YamlValue => {
    skip();
    const c = text[i];
    if (c === undefined) throw flowEnd("");
    if (c === "[") {
      i++;
      const list: YamlValue[] = [];
      for (;;) {
        skip();
        if (text[i] === "]") {
          i++;
          return list;
        }
        list.push(value());
        skip();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          return list;
        }
        throw flowEnd("Expected , or ] in a flow sequence.");
      }
    }
    if (c === "{") {
      i++;
      const map: { [key: string]: YamlValue } = Object.create(null);
      for (;;) {
        skip();
        if (text[i] === "}") {
          i++;
          return map;
        }
        const key = flowKey();
        skip();
        if (text[i] !== ":") throw flowEnd("Expected key: value in a flow mapping.");
        i++;
        if (Object.hasOwn(map, key)) throw new YamlError(`Duplicate key "${key}".`, line);
        skip();
        map[key] = text[i] === "," || text[i] === "}" ? null : value();
        skip();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          return map;
        }
        throw flowEnd("Expected , or } in a flow mapping.");
      }
    }
    if (c === '"' || c === "'") {
      const token = readQuoted(text, i, line);
      i = token.end;
      return token.value;
    }
    refuseIndicators(text.slice(i), line);
    const plain = readPlain(text, i, true);
    if (plain.raw === "" ) throw new YamlError("Missing value in a flow collection.", line);
    i = plain.end;
    return resolvePlain(plain.raw, line);
  };
  const flowKey = (): string => {
    skip();
    if (text[i] === '"' || text[i] === "'") {
      const token = readQuoted(text, i, line);
      i = token.end;
      return String(token.value);
    }
    refuseIndicators(text.slice(i), line);
    const plain = readPlain(text, i, true);
    if (plain.raw === "") throw new YamlError("Missing key in a flow mapping.", line);
    i = plain.end;
    return plain.raw;
  };
  const result = value();
  return { value: result, end: i };
}

/** Splits "key: rest" (key plain or quoted). Null when the line is not a mapping entry. */
function splitKey(body: string, line: number): { key: string; rest: string } | null {
  if (body[0] === '"' || body[0] === "'") {
    const token = readQuoted(body, 0, line);
    const after = body.slice(token.end);
    const match = /^\s*:(\s+|$)/.exec(after);
    if (!match) return null;
    return { key: String(token.value), rest: after.slice(match[0].length) };
  }
  if (body[0] === "[" || body[0] === "{") return null;
  refuseIndicators(body, line);
  const plain = readPlain(body, 0, false);
  if (body[plain.end] !== ":" || plain.raw === "") return null;
  return { key: plain.raw, rest: body.slice(plain.end + 1).replace(/^\s+/, "") };
}

const isDash = (body: string): boolean => body === "-" || body.startsWith("- ");

/** Parses `text`. The outIndent/inScalar maps feed the re-indenter. */
export function parseYaml(text: string, indentSize = 2): Parsed {
  const lines = splitLines(text);
  const outIndent: Array<number | undefined> = new Array(lines.length).fill(undefined);
  const inScalar: boolean[] = new Array(lines.length).fill(false);
  const markers: boolean[] = new Array(lines.length).fill(false);
  let pos = 0;

  const isMarker = (l: Line): boolean => l.indent === 0 && (DOC_START.test(l.body) || DOC_END.test(l.body));
  const peek = (): Line | undefined => {
    while (pos < lines.length && (lines[pos].blank || lines[pos].comment)) pos++;
    return pos < lines.length && !isMarker(lines[pos]) ? lines[pos] : undefined;
  };
  const checkIndent = (l: Line): void => {
    if (/^ *\t/.test(l.raw)) throw new YamlError("Tabs cannot be used for indentation.", l.no);
  };
  const setOut = (index: number, value: number): void => {
    outIndent[index] ??= value;
  };

  /** A value written after "key:" or "-" on the same line (already comment-stripped via restIsEmpty checks). */
  const inlineValue = (rest: string, lineIndex: number, base: number, out: number): YamlValue => {
    const l = lines[lineIndex];
    if (/^[|>]/.test(rest)) {
      const header = /^([|>])([+-]?)([1-9]?)([+-]?)(\s+#.*)?$/.exec(rest);
      if (!header) throw new YamlError("Invalid block scalar header.", l.no);
      return blockScalar(header[1] as "|" | ">", header[2] || header[4], header[3], base, out);
    }
    if (rest[0] === "[" || rest[0] === "{") {
      const token = parseFlow(rest, 0, l.no);
      if (!restIsEmpty(rest, token.end)) throw new YamlError("Unexpected text after a flow collection.", l.no);
      return token.value;
    }
    if (rest[0] === '"' || rest[0] === "'") {
      const token = readQuoted(rest, 0, l.no);
      if (!restIsEmpty(rest, token.end)) throw new YamlError("Unexpected text after a quoted string.", l.no);
      return token.value;
    }
    refuseIndicators(rest, l.no);
    const plain = readPlain(rest, 0, false);
    if (plain.end < rest.length && !restIsEmpty(rest, plain.end)) {
      throw new YamlError("Unexpected ':' in a value. Quote the value, or put it on its own line.", l.no);
    }
    return resolvePlain(plain.raw, l.no);
  };

  const blockScalar = (style: "|" | ">", chomp: string, digit: string, base: number, out: number): string => {
    // pos is on the line after the header.
    const collected: Array<{ index: number; text: string; blank: boolean }> = [];
    let contentIndent = digit ? base + Number(digit) : -1;
    while (pos < lines.length) {
      const l = lines[pos];
      if (l.blank && !/\S/.test(l.raw)) {
        collected.push({ index: pos, text: l.raw.length > Math.max(contentIndent, 0) ? l.raw.slice(Math.max(contentIndent, 0)) : "", blank: true });
        pos++;
        continue;
      }
      if (isMarker(l)) break;
      if (contentIndent < 0) {
        if (l.indent <= base) break;
        contentIndent = l.indent;
      }
      if (l.indent < contentIndent) break;
      collected.push({ index: pos, text: l.raw.slice(contentIndent), blank: false });
      pos++;
    }
    // Trailing blank lines belong to chomping, not to the text. Give them back to the main loop as blank.
    let trailing = 0;
    while (collected.length && collected[collected.length - 1].blank) {
      collected.pop();
      trailing++;
    }
    for (const c of collected) {
      inScalar[c.index] = true;
      if (!c.blank) outIndent[c.index] = out + (lines[c.index].indent - contentIndent);
    }
    const bodyLines = collected.map((c) => c.text);
    let value = "";
    if (style === "|") {
      value = bodyLines.join("\n");
    } else {
      let blanks = 0;
      let previous: string | null = null;
      for (const text of bodyLines) {
        if (text === "") {
          blanks++;
          continue;
        }
        if (previous === null) value += "\n".repeat(blanks) + text;
        else {
          const moreIndented = /^[ \t]/.test(text) || /^[ \t]/.test(previous);
          if (moreIndented) value += "\n".repeat(blanks + 1) + text;
          else value += blanks === 0 ? ` ${text}` : `${"\n".repeat(blanks)}${text}`;
        }
        previous = text;
        blanks = 0;
      }
    }
    if (bodyLines.length === 0) return chomp === "+" ? "\n".repeat(trailing) : "";
    if (chomp === "-") return value;
    if (chomp === "+") return `${value}\n${"\n".repeat(trailing)}`;
    return `${value}\n`;
  };

  const parseNode = (minIndent: number, out: number): YamlValue => {
    const line = peek();
    if (!line || line.indent < minIndent) return null;
    checkIndent(line);
    if (isDash(line.body)) return parseSeq(line.indent, out);
    const entry = splitKey(line.body, line.no);
    if (entry) return parseMap(line.indent, out);
    // A lone scalar or flow collection (a document that is just a value).
    setOut(pos, out);
    const index = pos;
    pos++;
    const value = inlineValue(line.body, index, line.indent - 1, out);
    return value;
  };

  const parseMap = (base: number, out: number): YamlValue => {
    const map: { [key: string]: YamlValue } = Object.create(null);
    for (;;) {
      const line = peek();
      if (!line || line.indent < base) break;
      checkIndent(line);
      if (line.indent > base) throw new YamlError("Unexpected indentation.", line.no);
      if (isDash(line.body)) {
        throw new YamlError("A sequence item cannot follow mapping keys at the same indentation.", line.no);
      }
      const entry = splitKey(line.body, line.no);
      if (!entry) throw new YamlError("Expected \"key: value\".", line.no);
      if (Object.hasOwn(map, entry.key)) throw new YamlError(`Duplicate key "${entry.key}".`, line.no);
      const index = pos;
      setOut(index, out);
      pos++;
      let value: YamlValue;
      if (restIsEmpty(entry.rest, 0)) {
        const next = peek();
        if (next && next.indent > base) value = parseNode(base + 1, out + indentSize);
        else if (next && next.indent === base && isDash(next.body)) value = parseSeq(base, out + indentSize);
        else value = null;
      } else {
        value = inlineValue(entry.rest, index, base, out + indentSize);
      }
      map[entry.key] = value;
      const after = peek();
      if (after && after.indent > base && !(restIsEmpty(entry.rest, 0))) {
        throw new YamlError("Unexpected indentation after a value. Multi-line plain or quoted scalars are not supported.", after.no);
      }
    }
    return map;
  };

  const parseSeq = (base: number, out: number): YamlValue => {
    const list: YamlValue[] = [];
    for (;;) {
      const line = peek();
      if (!line || line.indent < base) break;
      checkIndent(line);
      if (line.indent > base) throw new YamlError("Unexpected indentation.", line.no);
      if (!isDash(line.body)) break;
      const index = pos;
      setOut(index, out);
      const afterDash = line.body.slice(1);
      const spaces = /^ */.exec(afterDash)![0].length;
      const rest = afterDash.slice(spaces);
      if (restIsEmpty(rest, 0)) {
        pos++;
        const next = peek();
        list.push(next && next.indent > base ? parseNode(base + 1, out + indentSize) : null);
        continue;
      }
      const column = base + 1 + spaces;
      const nested = isDash(rest) || (splitKey(rest, line.no) !== null && !/^[|>]/.test(rest));
      if (nested) {
        // The node after the dash starts on this very line: treat the rest as a line of its own.
        lines[index] = { ...line, indent: column, body: rest, lead: line.lead + 2, virtual: true };
        list.push(parseNode(column, out + 2));
        continue;
      }
      pos++;
      list.push(inlineValue(rest, index, base, out + indentSize));
      const after = peek();
      if (after && after.indent > base && !/^[|>]/.test(rest)) {
        throw new YamlError("Unexpected indentation after a value. Multi-line plain or quoted scalars are not supported.", after.no);
      }
    }
    return list;
  };

  const documents: YamlValue[] = [];
  for (;;) {
    // Find the next document marker or content.
    while (pos < lines.length && (lines[pos].blank || lines[pos].comment)) pos++;
    if (pos >= lines.length) break;
    const l = lines[pos];
    if (l.indent === 0 && DOC_START.test(l.body)) {
      markers[pos] = true;
      pos++;
      continue;
    }
    if (l.indent === 0 && DOC_END.test(l.body)) {
      markers[pos] = true;
      pos++;
      continue;
    }
    if (l.indent === 0 && l.body.startsWith("---")) throw new YamlError("Content on the same line as --- is not supported.", l.no);
    if (l.indent === 0 && l.body.startsWith("%")) throw new YamlError("Directives are not supported.", l.no);
    checkIndent(l);
    const value = parseNode(0, 0);
    const stray = peek();
    if (stray) throw new YamlError("Unexpected content. Check the indentation.", stray.no);
    documents.push(value);
  }
  // `---` followed by nothing is an empty (null) document; keep one so a lone marker is not "no YAML".
  if (documents.length === 0 && markers.some(Boolean)) documents.push(null);
  return { documents, outIndent, inScalar, lines, markers };
}

/** Deep equality for parsed YAML values (NaN equals NaN). */
export function yamlEqual(a: YamlValue, b: YamlValue): boolean {
  if (typeof a === "number" && typeof b === "number") return Object.is(a, b) || a === b;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => yamlEqual(v, b[i]));
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  return ak.length === bk.length && ak.every((k) => Object.hasOwn(b, k) && yamlEqual((a as Record<string, YamlValue>)[k], (b as Record<string, YamlValue>)[k]));
}

/**
 * Re-indents YAML with `indentSize` spaces per level, keeping every comment, key
 * order and value. Only whitespace changes. The result is parsed again and
 * must equal the input's data, otherwise nothing is returned.
 */
export function reindentYaml(text: string, indentSize = 2): string {
  const parsed = parseYaml(text, indentSize);
  const { lines, outIndent, inScalar, markers } = parsed;
  // Comments and blank lines take the indent of the next content line.
  const nextIndent: number[] = new Array(lines.length).fill(0);
  let upcoming = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (outIndent[i] !== undefined && !inScalar[i]) upcoming = outIndent[i] as number;
    else if (markers[i]) upcoming = 0;
    nextIndent[i] = upcoming;
  }
  const result: string[] = [];
  const original = splitLines(text);
  lines.forEach((l, i) => {
    const src = original[i];
    if (markers[i]) result.push(src.body);
    else if (inScalar[i]) result.push(outIndent[i] === undefined ? "" : " ".repeat(outIndent[i] as number) + src.raw.slice(src.indent));
    else if (src.blank) result.push("");
    else if (src.comment) result.push(" ".repeat(nextIndent[i]) + src.body);
    else {
      const lead = "- ".repeat(l.lead / 2);
      result.push(" ".repeat(outIndent[i] as number) + lead + l.body);
    }
  });
  while (result.length > 1 && result[result.length - 1] === "" && result[result.length - 2] === "") result.pop();
  const output = result.join("\n");
  const before = parseYaml(text).documents;
  const after = parseYaml(output).documents;
  if (before.length !== after.length || !before.every((d, i) => yamlEqual(d, after[i]))) {
    throw new YamlError("Could not re-indent this safely: the result would not match the input's data. Nothing was changed.", 1);
  }
  return output;
}

/** The documents as JSON text (one document, or an array of them). NaN and Infinity cannot be written as JSON. */
export function yamlToJson(text: string, indentSize: number): string {
  const { documents } = parseYaml(text);
  const check = (value: YamlValue): void => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new YamlError("NaN and Infinity cannot be written as JSON.", 1);
    if (Array.isArray(value)) value.forEach(check);
    else if (value && typeof value === "object") Object.values(value).forEach(check);
  };
  documents.forEach(check);
  if (documents.length === 0) return "null";
  return JSON.stringify(documents.length === 1 ? documents[0] : documents, null, indentSize);
}

const AMBIGUOUS_WORDS = /^(y|Y|yes|Yes|YES|n|N|no|No|NO|on|On|ON|off|Off|OFF|null|Null|NULL|true|True|TRUE|false|False|FALSE|~)$/;

function scalarText(value: string): string {
  const needsQuotes =
    value === "" ||
    value !== value.trim() ||
    AMBIGUOUS_WORDS.test(value) ||
    typeof resolveSafely(value) !== "string" ||
    /^\d{4}-\d{2}-\d{2}/.test(value) ||
    /^[-?:,[\]{}#&*!|>'"%@`]/.test(value) ||
    /: |:$| #|\s$/.test(value) ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff]/.test(value);
  return needsQuotes ? JSON.stringify(value) : value;
}

function resolveSafely(value: string): YamlValue {
  try {
    return resolvePlain(value, 1);
  } catch {
    return 0;
  }
}

function emit(value: unknown, indentSize: number): string[] {
  const pad = " ".repeat(indentSize);
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) {
      if (Array.isArray(item) ? item.length > 0 : item !== null && typeof item === "object" && Object.keys(item).length > 0) {
        const child = emit(item, indentSize);
        out.push(`- ${child[0]}`, ...child.slice(1).map((l) => `  ${l}`));
      } else {
        out.push(`- ${inline(item)}`);
      }
    }
    return out;
  }
  const out: string[] = [];
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const k = scalarText(key);
    if (Array.isArray(item) ? item.length > 0 : item !== null && typeof item === "object" && Object.keys(item).length > 0) {
      out.push(`${k}:`, ...emit(item, indentSize).map((l) => pad + l));
    } else {
      out.push(`${k}: ${inline(item)}`);
    }
  }
  return out;
}

function inline(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return scalarText(value);
  if (Array.isArray(value)) return "[]";
  if (typeof value === "object") return "{}";
  return Object.is(value, -0) ? "-0" : String(value);
}

/** JSON text to block-style YAML. Throws a SyntaxError for invalid JSON. */
export function jsonToYaml(text: string, indentSize: number): string {
  const value: unknown = JSON.parse(text);
  const isCollection = value !== null && typeof value === "object";
  if (!isCollection || (Array.isArray(value) ? value.length === 0 : Object.keys(value as object).length === 0)) return inline(value);
  return emit(value, indentSize).join("\n");
}
