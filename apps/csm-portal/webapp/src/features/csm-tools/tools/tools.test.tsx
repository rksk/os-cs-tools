
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { toBase64 } from "@features/csm-tools/utils/base64";
import { runRegex, type RegexRequest } from "@features/csm-tools/utils/regex";
import Base64DecodeTool from "./Base64DecodeTool";
import ChartDesignerTool from "./ChartDesignerTool";
import CorsBuilderTool from "./CorsBuilderTool";
import DiffViewerTool from "./DiffViewerTool";
import HashTool from "./HashTool";
import HtmlDecodeTool from "./HtmlDecodeTool";
import HttpStatusTool from "./HttpStatusTool";
import ImageEditorTool from "./ImageEditorTool";
import JsonBeautifyTool from "./JsonBeautifyTool";
import JwtDecodeTool from "./JwtDecodeTool";
import PasswordTool from "./PasswordTool";
import RegexTesterTool from "./RegexTesterTool";
import SamlDecodeTool from "./SamlDecodeTool";
import TimestampTool from "./TimestampTool";
import UuidTool from "./UuidTool";
import XmlBeautifyTool from "./XmlBeautifyTool";
import CertificateDecoderTool from "./CertificateDecoderTool";
import CsrDecoderTool from "./CsrDecoderTool";
import CsrGeneratorTool from "./CsrGeneratorTool";
import KeystoreViewerTool from "./KeystoreViewerTool";
import SubnetCalculatorTool from "./SubnetCalculatorTool";
import TimeZoneTool from "./TimeZoneTool";
import YamlTool from "./YamlTool";
import { base64ToBytes, pemBlocks, toPem } from "@features/csm-tools/utils/asn1";
import {
  AES_P12_BASE64,
  EC_CSR_PEM,
  EXPIRED_CERT_PEM,
  LEGACY_P12_BASE64,
  RSA_CERT_PEM,
  RSA_CSR_PEM,
  STORE_PASSWORD,
  TRUST_JKS_BASE64,
} from "@features/csm-tools/utils/testFixtures";

// Nothing a tool is given may leave the page, be stored or be logged. The spies
// are made fresh for every test: restoring them after one test would leave the
// next test checking spies that no longer record anything.
const fetchSpy = vi.fn();
const beaconSpy = vi.fn();
let setItemSpy: ReturnType<typeof vi.spyOn>;
let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;
let xhrOpen: ReturnType<typeof vi.spyOn>;

/**
 * jsdom has no Worker. This stands in for the regex worker: it runs the same
 * pure function on a microtask, or never answers when `hang` is set. It is
 * local, like the real one: it makes no network call.
 */
const workers: Array<{ terminated: boolean }> = [];
let hangWorkers = false;
class FakeRegexWorker {
  terminated = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    workers.push(this);
  }
  postMessage(req: RegexRequest): void {
    if (hangWorkers) return;
    queueMicrotask(() => {
      if (!this.terminated) this.onmessage?.({ data: { id: req.id, result: runRegex(req.pattern, req.flags, req.text) } });
    });
  }
  terminate(): void {
    this.terminated = true;
  }
}

beforeEach(() => {
  workers.length = 0;
  hangWorkers = false;
  vi.stubGlobal("Worker", FakeRegexWorker);
  vi.stubGlobal("fetch", fetchSpy);
  Object.defineProperty(navigator, "sendBeacon", { value: beaconSpy, configurable: true });
  xhrOpen = vi.spyOn(XMLHttpRequest.prototype, "open");
  setItemSpy = vi.spyOn(Storage.prototype, "setItem");
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchSpy.mockClear();
  beaconSpy.mockClear();
});

function expectNothingLeft(): void {
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(beaconSpy).not.toHaveBeenCalled();
  expect(xhrOpen).not.toHaveBeenCalled();
  expect(setItemSpy).not.toHaveBeenCalled();
  expect(window.location.search).toBe("");
  expect(window.location.hash).toBe("");
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
}

function type(label: string | RegExp, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function segment(value: unknown): string {
  return toBase64(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("converter tools", () => {
  it("decodes as you type, shows an error for bad input, and clears", () => {
    render(<Base64DecodeTool />);
    type("Input (Base64)", "SmFuZSBEb2U=");
    expect(screen.getByLabelText("Output (plain text)")).toHaveValue("Jane Doe");
    type("Input (Base64)", "***");
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid Base64 string. Please check your input.");
    expect(screen.getByLabelText("Output (plain text)")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByLabelText("Input (Base64)")).toHaveValue("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expectNothingLeft();
  });

  it("copies the output", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<Base64DecodeTool />);
    expect(screen.getByRole("button", { name: "Copy output" })).toBeDisabled();
    type("Input (Base64)", "SmFuZSBEb2U=");
    fireEvent.click(screen.getByRole("button", { name: "Copy output" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Jane Doe"));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("shows decoded HTML as text, never as markup", () => {
    const { container } = render(<HtmlDecodeTool />);
    type("Input (HTML-encoded)", "&lt;img src=x onerror=alert(1)&gt; &amp; done");
    expect(screen.getByLabelText("Output (plain text)")).toHaveValue("<img src=x onerror=alert(1)> & done");
    expect(container.querySelector("img")).toBeNull();
    expectNothingLeft();
  });

  it("formats JSON, switches to minify and changes the indent", () => {
    render(<JsonBeautifyTool />);
    type("Input (JSON)", '{"a":[1,2]}');
    expect(screen.getByLabelText("Output (formatted)")).toHaveValue('{\n  "a": [\n    1,\n    2\n  ]\n}');
    fireEvent.click(screen.getByRole("button", { name: "Minify" }));
    expect(screen.getByLabelText("Output (minified)")).toHaveValue('{"a":[1,2]}');
    expect(screen.queryByLabelText("Indent")).not.toBeInTheDocument();
    expectNothingLeft();
  });

  it("formats XML and reports malformed XML", () => {
    render(<XmlBeautifyTool />);
    type("Input (XML)", "<a><b>x</b></a>");
    expect(screen.getByLabelText("Output (formatted)")).toHaveValue("<a>\n  <b>x</b>\n</a>");
    type("Input (XML)", "<a><b></a>");
    expect(screen.getByRole("alert")).toHaveTextContent(/^Invalid XML: /);
    expectNothingLeft();
  });

  it("decodes a SAML message", async () => {
    render(<SamlDecodeTool />);
    expect(screen.getByText("Decoded locally in your browser")).toBeInTheDocument();
    type("Input (encoded SAML)", toBase64("<a><b>x</b></a>"));
    await waitFor(() => expect(screen.getByLabelText("Output (XML)")).toHaveValue("<a>\n  <b>x</b>\n</a>"));
    expectNothingLeft();
  });
});

describe("JWT decode", () => {
  const token = (payload: unknown): string => `${segment({ alg: "none", typ: "JWT" })}.${segment(payload)}.c2ln`;

  it("shows header, payload, signature and an expired notice, with the local-only note", () => {
    render(<JwtDecodeTool />);
    expect(screen.getByText("Decoded locally in your browser")).toBeInTheDocument();
    type("JWT token", token({ sub: "jane.doe@example.com", exp: 1000000000 }));
    expect(screen.getByText(/^Expired: the exp claim is/)).toBeInTheDocument();
    expect(screen.getByLabelText("Header")).toHaveTextContent('"alg": "none"');
    expect(screen.getByLabelText("Payload")).toHaveTextContent('"sub": "jane.doe@example.com"');
    expect(screen.getByLabelText("Signature (not verified)")).toHaveTextContent("c2ln");
    expectNothingLeft();
  });

  it("says not expired (not valid) for a future exp, and never claims the signature is good", () => {
    render(<JwtDecodeTool />);
    type("JWT token", token({ exp: 4102444800 }));
    expect(screen.getByText(/^Not expired: the exp claim is/)).toBeInTheDocument();
    expect(screen.queryByText(/valid/i, { selector: "[role=alert], .MuiAlert-message" })).not.toBeInTheDocument();
    expect(screen.getByText(/signature is not verified/i)).toBeInTheDocument();
  });

  it("turns the notice to Expired by itself when exp passes, and shows big numbers unchanged", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
      render(<JwtDecodeTool />);
      const exp = Math.floor(Date.now() / 1000) + 60;
      const raw = `${segment({ alg: "none" })}.${toBase64(`{"id":9007199254740993,"exp":${exp}}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.c2ln`;
      type("JWT token", raw);
      expect(screen.getByText(/^Not expired:/)).toBeInTheDocument();
      expect(screen.getByLabelText("Payload")).toHaveTextContent('"id": 9007199254740993');
      act(() => {
        vi.advanceTimersByTime(59_000);
      });
      expect(screen.getByText(/^Not expired:/)).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(screen.getByText(/^Expired:/)).toBeInTheDocument();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports no exp and a malformed token", () => {
    render(<JwtDecodeTool />);
    type("JWT token", token({ sub: "x" }));
    expect(screen.getByText("No expiry (exp) claim found in the payload.")).toBeInTheDocument();
    type("JWT token", "a.b");
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid JWT: expected 3 parts separated by dots.");
    expect(screen.queryByLabelText("Header")).not.toBeInTheDocument();
  });
});

describe("generators", () => {
  it("hashes the input with all four algorithms", async () => {
    render(<HashTool />);
    type("Input", "abc");
    const list = await screen.findByLabelText("Hashes");
    await waitFor(() => expect(within(list).getAllByRole("button", { name: /^Copy / })).toHaveLength(4));
    expect(within(list).getByText("900150983cd24fb0d6963f7d28e17f72")).toBeInTheDocument();
    expect(
      within(list).getByText("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
    ).toBeInTheDocument();
    expectNothingLeft();
  });

  it("hashes whitespace-only input, and Clear resets", async () => {
    render(<HashTool />);
    type("Input", " ");
    const list = await screen.findByLabelText("Hashes");
    // MD5 of a single space.
    await waitFor(() => expect(within(list).getByText("7215ee9c7d9dc229d2921a40e899ec5f")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByLabelText("Hashes")).not.toBeInTheDocument();
  });

  it("makes several UUIDs and offers Copy all", () => {
    render(<UuidTool />);
    fireEvent.change(screen.getByLabelText("Count"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    expect(within(screen.getByLabelText("Generated UUIDs")).getAllByText(/^[0-9a-f-]{36}$/)).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Copy all" })).toBeInTheDocument();
    expectNothingLeft();
  });

  it("generates a password of the chosen length and strength, and refuses an empty selection", () => {
    render(<PasswordTool />);
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    const password = (screen.getByLabelText("Password") as HTMLInputElement).value;
    expect(password).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(screen.getByRole("progressbar", { name: "Password strength" })).toHaveAttribute("aria-valuetext", "Very Strong");

    for (const name of [/Uppercase/, /Lowercase/, /Numbers/]) fireEvent.click(screen.getByRole("checkbox", { name }));
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Select at least one character type.");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expectNothingLeft();
  });
});

describe("utilities", () => {
  it("converts a timestamp", () => {
    render(<TimestampTool />);
    type(/Unix seconds\/ms or date string/, "1700000000");
    const rows = screen.getByLabelText("Converted values");
    expect(within(rows).getByText("2023-11-14T22:13:20.000Z")).toBeInTheDocument();
    type(/Unix seconds\/ms or date string/, "nonsense");
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid timestamp or date string.");
    fireEvent.click(screen.getByRole("button", { name: "Now" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expectNothingLeft();
  });

  it("filters the HTTP status list and reports no match", () => {
    render(<HttpStatusTool />);
    expect(screen.getByRole("heading", { name: "4xx Client Error" })).toBeInTheDocument();
    type(/Search by code/, "teapot");
    expect(screen.getByText("I'm a Teapot")).toBeInTheDocument();
    expect(screen.queryByText("Not Found")).not.toBeInTheDocument();
    type(/Search by code/, "zzzz");
    expect(screen.getByText("No matching status codes.")).toBeInTheDocument();
  });

  it("builds CORS headers live and warns about a wildcard with credentials", () => {
    render(<CorsBuilderTool />);
    expect(screen.getByLabelText("Response headers")).toHaveValue(
      [
        "Access-Control-Allow-Origin: *",
        "Access-Control-Allow-Methods: GET, POST, OPTIONS",
        "Access-Control-Allow-Headers: Content-Type, Authorization",
        "Access-Control-Max-Age: 86400",
      ].join("\n"),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Access-Control-Allow-Credentials: true" }));
    expect(screen.getByText(/refuse a wildcard origin/)).toBeInTheDocument();
    type("Access-Control-Allow-Origin", "https://app.example.com");
    expect(screen.queryByText(/refuse a wildcard origin/)).not.toBeInTheDocument();
    expect((screen.getByLabelText("Response headers") as HTMLTextAreaElement).value).toContain(
      "Access-Control-Allow-Credentials: true",
    );
  });

  it("highlights regex matches with elements, not markup", async () => {
    const { container } = render(<RegexTesterTool />);
    type("Pattern", "<b>|\\d+");
    type("Test string", "x <b>bold</b> 42");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("2 matches found"));
    const marks = Array.from(container.querySelectorAll("mark")).map((m) => m.textContent);
    expect(marks).toEqual(["<b>", "42"]);
    // The pasted "<b>" is text: no <b> element exists in the output.
    expect(container.querySelector("b")).toBeNull();
    type("Pattern", "(");
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Invalid regex: /);
    expectNothingLeft();
  });

  it("stops a regex that does not finish, shows a timeout, and recovers on new input", async () => {
    vi.useFakeTimers();
    try {
      hangWorkers = true;
      render(<RegexTesterTool />);
      type("Pattern", "^(a+)+$");
      type("Test string", "aaaaaaaaaaaaaaaaaaaaaaaaaaaa!");
      expect(screen.getByRole("status")).toHaveTextContent("Testing...");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(screen.getByRole("alert")).toHaveTextContent(/took longer than 2 seconds/);
      expect(workers[workers.length - 1].terminated).toBe(true);
      // The page is still usable: a new input starts a fresh run.
      hangWorkers = false;
      type("Pattern", "a+");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.queryByText(/took longer/)).not.toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("1 match found");
      expectNothingLeft();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the worker of an earlier input so its result cannot show", async () => {
    hangWorkers = true;
    render(<RegexTesterTool />);
    type("Pattern", "a");
    type("Test string", "aaa");
    const first = workers[workers.length - 1];
    hangWorkers = false;
    type("Test string", "bbb");
    expect(first.terminated).toBe(true);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("0 matches found"));
  });

  it("shows a line diff with its counts", () => {
    const { container } = render(<DiffViewerTool />);
    type("Original", "one\ntwo");
    type("Modified", "one\n<i>2</i>");
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(screen.getByRole("status")).toHaveTextContent("+1 added -1 removed");
    const diff = screen.getByLabelText("Differences");
    expect(diff).toHaveTextContent("- two");
    expect(diff).toHaveTextContent("+ <i>2</i>");
    expect(container.querySelector("i")).toBeNull();
    type("Original", "");
    type("Modified", "");
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Please enter text in both panels.");
    expectNothingLeft();
  });
});

describe("Chart Designer", () => {
  it("asks for data, reports a parse error, and draws a chart from valid data without leaving the page", () => {
    const { container } = render(<ChartDesignerTool />);
    fireEvent.click(screen.getByRole("button", { name: "Generate chart" }));
    expect(screen.getByRole("alert")).toHaveTextContent('Please enter data or select "Load example" first.');

    type("Data (comma-separated)", "Labels, A");
    fireEvent.click(screen.getByRole("button", { name: "Generate chart" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/^Parse error: Need at least 2 rows/);

    fireEvent.click(screen.getByRole("button", { name: "Load example" }));
    type("Title", "<b>Sales</b>");
    fireEvent.click(screen.getByRole("button", { name: "Generate chart" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const chart = screen.getByRole("img", { name: "Bar chart: <b>Sales</b>. 4 categories, 3 series." });
    expect(chart.querySelectorAll(".recharts-bar").length).toBe(3);
    const legend = screen.getByLabelText("Legend");
    expect(within(legend).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Products", "Services", "Support"]);
    // The title is text, never markup.
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByRole("heading", { name: "<b>Sales</b>" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download PNG" })).toBeEnabled();
    expectNothingLeft();
  });

  it("switches type, shows the pie hint and hides axis options for a single-series chart", () => {
    render(<ChartDesignerTool />);
    expect(screen.getByLabelText("Y min")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Doughnut" }));
    expect(screen.getByText("Single series: two columns, Category and Value.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Y min")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load example" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate chart" }));
    expect(screen.getByRole("img", { name: /^Doughnut chart\. 3 slices\.$/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("img", { name: /Doughnut chart/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Data (comma-separated)")).toHaveValue("");
    expectNothingLeft();
  });
});

describe("Image Editor", () => {
  const created: string[] = [];
  const revoked: string[] = [];
  let anchorClick: ReturnType<typeof vi.spyOn>;

  /** A canvas context that records nothing and fails nothing; jsdom has no canvas. */
  function fakeContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
    return new Proxy({ canvas } as unknown as CanvasRenderingContext2D, {
      get(target, prop) {
        if (prop in target) return (target as never)[prop];
        if (prop === "getImageData") {
          return (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
        }
        return () => undefined;
      },
      set: () => true,
    });
  }

  beforeEach(() => {
    created.length = 0;
    revoked.length = 0;
    let n = 0;
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => {
        const url = `blob:test/${++n}`;
        created.push(url);
        return url;
      }),
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn((u: string) => revoked.push(u)), configurable: true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return fakeContext(this);
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb: BlobCallback) => cb(new Blob(["x".repeat(2048)])));
    anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 200;
        naturalHeight = 100;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    vi.stubGlobal("ImageData", class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} });
  });

  function open(type = "image/png"): void {
    const input = screen.getByLabelText("Choose image file");
    fireEvent.change(input, { target: { files: [new File(["x"], "shot.png", { type })] } });
  }

  it("starts with a drop zone, refuses a file that is not an image, and loads an image", async () => {
    render(<ImageEditorTool />);
    expect(screen.getByRole("button", { name: "Choose image" })).toBeInTheDocument();
    open("text/plain");
    expect(screen.getByRole("alert")).toHaveTextContent("That is not an image file.");
    expect(created).toHaveLength(0);

    open();
    expect(await screen.findByRole("img", { name: /^Image being edited/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Current size: 200 by 100")).toBeInTheDocument();
    expect(screen.getByText("Estimated file size: 2.0 KB")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    // The temporary address used to decode the file is released.
    expect(revoked).toEqual(created);
    expectNothingLeft();
  });

  it("resizes with a locked ratio, crops from the number boxes, and undoes and redoes", async () => {
    render(<ImageEditorTool />);
    open();
    await screen.findByRole("img", { name: /^Image being edited/ });

    type("Width", "100");
    expect(screen.getByLabelText("Height")).toHaveValue(50);
    fireEvent.click(screen.getByRole("button", { name: "Resize" }));
    expect(screen.getByText("Current size: 100 by 50")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();

    type("Width", "9000");
    fireEvent.click(screen.getByRole("button", { name: "Resize" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Max dimension is 8000px.");

    fireEvent.click(screen.getByRole("button", { name: "Crop" }));
    expect(screen.getByRole("button", { name: "Apply crop" })).toBeDisabled();
    type("Crop width", "40");
    type("Crop height", "20");
    fireEvent.click(screen.getByRole("button", { name: "Apply crop" }));
    expect(screen.getByText("Current size: 40 by 20")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText("Current size: 100 by 50")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(screen.getByText("Current size: 40 by 20")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(screen.getByText("Current size: 100 by 50")).toBeInTheDocument();
    expectNothingLeft();
  });

  it("downloads in the chosen format, releases the file address, and clears", async () => {
    render(<ImageEditorTool />);
    open();
    await screen.findByRole("img", { name: /^Image being edited/ });
    const before = created.length;
    expect(screen.queryByText(/^Quality:/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(created).toHaveLength(before + 1);
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect((anchorClick.mock.contexts[0] as HTMLAnchorElement).download).toBe("edited.png");
    await waitFor(() => expect(revoked).toContain(created[before]));

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByRole("button", { name: "Choose image" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /^Image being edited/ })).not.toBeInTheDocument();
    expectNothingLeft();
  });

  it("draws a redaction with the pointer and records an undo step", async () => {
    render(<ImageEditorTool />);
    open();
    const canvas = await screen.findByRole("img", { name: /^Image being edited/ });
    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, pointerId: 1, isPrimary: true, button: 0 });
    fireEvent.pointerUp(canvas, { clientX: 60, clientY: 40, pointerId: 1, isPrimary: true, button: 0 });
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
    expectNothingLeft();
  });

  describe("a drag that is not committed", () => {
    const press = { clientX: 10, clientY: 10, pointerId: 1, isPrimary: true, button: 0 };

    it("is abandoned on pointer cancel and on lost capture: no preview stays and nothing is added", async () => {
      const drawImage = vi.fn();
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
        return new Proxy(fakeContext(this), {
          get: (t, prop) => (prop === "drawImage" ? drawImage : (t as never)[prop]),
        });
      } as never);
      render(<ImageEditorTool />);
      open();
      const canvas = await screen.findByRole("img", { name: /^Image being edited/ });
      for (const end of [fireEvent.pointerCancel, fireEvent.lostPointerCapture]) {
        fireEvent.pointerDown(canvas, press);
        fireEvent.pointerMove(canvas, { ...press, clientX: 60, clientY: 40 });
        expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
        const before = drawImage.mock.calls.length;
        end(canvas, press);
        // The display was repainted from the committed picture, and export is back.
        expect(drawImage.mock.calls.length).toBeGreaterThan(before);
        expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
        // A late pointer up has no drag to commit.
        fireEvent.pointerUp(canvas, { ...press, clientX: 60, clientY: 40 });
        expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
      }
    });

    it("ignores a non-primary pointer or a non-primary button", async () => {
      render(<ImageEditorTool />);
      open();
      const canvas = await screen.findByRole("img", { name: /^Image being edited/ });
      fireEvent.pointerDown(canvas, { ...press, isPrimary: false });
      expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
      fireEvent.pointerUp(canvas, { ...press, clientX: 60, clientY: 40, isPrimary: false });
      fireEvent.pointerDown(canvas, { ...press, button: 2 });
      expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
      fireEvent.pointerUp(canvas, { ...press, clientX: 60, clientY: 40, button: 2 });
      expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    });

    it("cannot export while a drag is active, and exports again once it ends", async () => {
      render(<ImageEditorTool />);
      open();
      const canvas = await screen.findByRole("img", { name: /^Image being edited/ });
      fireEvent.pointerDown(canvas, press);
      expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Copy" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      expect(anchorClick).not.toHaveBeenCalled();
      fireEvent.pointerUp(canvas, { ...press, clientX: 60, clientY: 40 });
      expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Copy" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
    });

    it("exports the committed canvas, never the display canvas that holds the preview", async () => {
      const exported: HTMLCanvasElement[] = [];
      vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
        exported.push(this);
        cb(new Blob(["x"]));
      } as never);
      render(<ImageEditorTool />);
      open();
      const display = await screen.findByRole("img", { name: /^Image being edited/ });
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      expect(exported.length).toBeGreaterThan(0);
      expect(exported).not.toContain(display);
    });
  });

  it("adds a text label through a dialog, not a browser prompt", async () => {
    const prompt = vi.spyOn(window, "prompt");
    render(<ImageEditorTool />);
    open();
    const canvas = await screen.findByRole("img", { name: /^Image being edited/ });
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    fireEvent.pointerDown(canvas, { clientX: 5, clientY: 5, pointerId: 1, isPrimary: true, button: 0 });
    type("Label text", "Jane Doe");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe("Certificate Decoder", () => {
  beforeEach(() => {
    // The fixtures are valid from 2026-12-23 for a hundred years; pin the clock so the banner never depends on today.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("decodes a pasted certificate: banner, names, SANs, usage and fingerprints", async () => {
    render(<CertificateDecoderTool />);
    expect(screen.getByText("Decoded locally in your browser")).toBeInTheDocument();
    type("Certificate (PEM or Base64 DER)", RSA_CERT_PEM);
    expect(await screen.findByText(/^Within its validity period: not expired, valid until \w{3}, 29 Nov 2126/)).toBeInTheDocument();
    const cert = screen.getByRole("region", { name: "Certificate" });
    expect(within(cert).getAllByText("Common name")[0].nextElementSibling).toHaveTextContent("example.test");
    expect(within(cert).getByText("DNS:www.example.test")).toBeInTheDocument();
    expect(within(cert).getByText("IP:192.0.2.10")).toBeInTheDocument();
    expect(within(cert).getByText("TLS Server Authentication")).toBeInTheDocument();
    expect(within(cert).getByText("Self-signed: the subject and issuer are the same.")).toBeInTheDocument();
    expect(
      within(cert).getByText("29:DB:C2:6F:BD:EE:79:E6:7E:E7:BE:32:5C:DB:3E:E7:A4:CD:91:AD"),
    ).toBeInTheDocument();
    expect(within(cert).getByRole("button", { name: "Copy SHA-256" })).toBeInTheDocument();
    expectNothingLeft();
  });

  it("says a certificate is expired, and shows every certificate of a bundle", async () => {
    render(<CertificateDecoderTool />);
    type("Certificate (PEM or Base64 DER)", `${EXPIRED_CERT_PEM}\n${RSA_CERT_PEM}`);
    expect(await screen.findByText(/^Expired on Thu, 02 Jan 2020/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Certificate 1 of 2" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Certificate 2 of 2" })).toBeInTheDocument();
  });

  it("refuses a private key and reports malformed input", async () => {
    render(<CertificateDecoderTool />);
    type("Certificate (PEM or Base64 DER)", "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----");
    expect(await screen.findByRole("alert")).toHaveTextContent(/private key/);
    expect(screen.queryByRole("region", { name: "Certificate" })).not.toBeInTheDocument();
    type("Certificate (PEM or Base64 DER)", "***");
    expect(await screen.findByText(/Invalid Base64/)).toBeInTheDocument();
    expectNothingLeft();
  });

  it("reads a DER file chosen with the file button, and clears", async () => {
    render(<CertificateDecoderTool />);
    const der = pemBlocks(RSA_CERT_PEM)[0].der;
    const file = new File([new Uint8Array(der)], "example.der");
    fireEvent.change(screen.getByLabelText("Choose certificate file"), { target: { files: [file] } });
    expect(await screen.findByRole("region", { name: "Certificate" })).toBeInTheDocument();
    expect((screen.getByLabelText("Certificate (PEM or Base64 DER)") as HTMLTextAreaElement).value).toBe(RSA_CERT_PEM);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByLabelText("Certificate (PEM or Base64 DER)")).toHaveValue("");
    expect(screen.queryByRole("region", { name: "Certificate" })).not.toBeInTheDocument();
    expectNothingLeft();
  });

  it("reads a PEM file dropped on the drop zone and refuses an oversize file", async () => {
    render(<CertificateDecoderTool />);
    const zone = screen.getByText("Or drop a certificate file here").closest("div") as HTMLElement;
    fireEvent.drop(zone, { dataTransfer: { files: [new File([RSA_CERT_PEM], "example.pem")] } });
    expect(await screen.findByRole("region", { name: "Certificate" })).toBeInTheDocument();
    const big = new File([new Uint8Array(1024 * 1024 + 1)], "big.der");
    fireEvent.change(screen.getByLabelText("Choose certificate file"), { target: { files: [big] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(/larger than 1 MB/);
  });
});

describe("CSR Decoder", () => {
  it("decodes a request and reports that its own signature verifies", async () => {
    render(<CsrDecoderTool />);
    type("Certificate request (PEM or Base64 DER)", RSA_CSR_PEM);
    const region = await screen.findByRole("region", { name: "Decoded request" });
    expect(within(region).getByText("DNS:www.example.test")).toBeInTheDocument();
    expect(within(region).getByText("RSA (2048 bits)")).toBeInTheDocument();
    expect(within(region).getByText(/^valid: the request was signed by the key it contains/)).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Copy SHA-256" })).toBeInTheDocument();
    type("Certificate request (PEM or Base64 DER)", EC_CSR_PEM);
    await waitFor(() => expect(screen.getByText("ECDSA with SHA-384")).toBeInTheDocument());
    expectNothingLeft();
  });

  it("warns when the signature does not verify, and rejects a certificate pasted by mistake", async () => {
    render(<CsrDecoderTool />);
    const der = new Uint8Array(pemBlocks(EC_CSR_PEM)[0].der);
    der[new TextDecoder("latin1").decode(der).indexOf("Example Org")] = "X".charCodeAt(0);
    type("Certificate request (PEM or Base64 DER)", toPem(der, "CERTIFICATE REQUEST"));
    expect(await screen.findByText(/signature does not verify/)).toBeInTheDocument();
    type("Certificate request (PEM or Base64 DER)", RSA_CERT_PEM);
    expect(await screen.findByRole("alert")).toHaveTextContent(/No certificate request found/);
  });
});

describe("CSR Generator", () => {
  it("makes a request and key, warns about the key, and wipes both on Clear", async () => {
    render(<CsrGeneratorTool />);
    fireEvent.click(screen.getByRole("button", { name: "Generate CSR" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Common name (CN) is required.");

    type(/Common name \(CN\)/, "gen.example.test");
    type("Organization (O)", "Example Org");
    type("Country (C)", "us");
    type("Subject alternative names", "gen.example.test, 192.0.2.8");
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Key type" }));
    fireEvent.click(await screen.findByRole("option", { name: "EC P-256" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate CSR" }));
    const csr = (await screen.findByLabelText("Certificate signing request (PEM)")) as HTMLTextAreaElement;
    expect(csr.value).toMatch(/^-----BEGIN CERTIFICATE REQUEST-----/);
    expect((screen.getByLabelText("Private key (PKCS#8 PEM)") as HTMLTextAreaElement).value).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    expect(screen.getByText(/exists only in this browser tab/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy private key" })).toBeEnabled();
    expectNothingLeft();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByLabelText("Private key (PKCS#8 PEM)")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Certificate signing request (PEM)")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Common name \(CN\)/)).toHaveValue("");
  });

  it("reports a bad country code or address before making a key", async () => {
    render(<CsrGeneratorTool />);
    type(/Common name \(CN\)/, "gen.example.test");
    type("Country (C)", "USA");
    fireEvent.click(screen.getByRole("button", { name: "Generate CSR" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Country must be a two-letter code such as US.");
    expect(screen.queryByLabelText("Private key (PKCS#8 PEM)")).not.toBeInTheDocument();
  });
});

describe("YAML Linter / Formatter", () => {
  const output = (): HTMLTextAreaElement => screen.getByLabelText(/^(Result|Output)/) as HTMLTextAreaElement;

  it("validates, and names the line of a problem", () => {
    render(<YamlTool />);
    type("Input (YAML)", "a: 1\nb:\n  - x\n");
    expect(output().value).toBe("Valid YAML: 1 document.\nTop level: a mapping with 2 keys");
    type("Input (YAML)", "a: 1\na: 2");
    expect(screen.getByRole("alert")).toHaveTextContent('Line 2: Duplicate key "a".');
    type("Input (YAML)", "a: &x 1");
    expect(screen.getByRole("alert")).toHaveTextContent("Line 1: Anchors and aliases are not supported.");
    expectNothingLeft();
  });

  it("beautifies with a chosen indent and converts both ways", () => {
    render(<YamlTool />);
    type("Input (YAML)", "a:\n      b: 1\n      # note\n      c: [1, 2]\n");
    fireEvent.click(screen.getByRole("button", { name: "Beautify" }));
    expect(output().value).toBe("a:\n  b: 1\n  # note\n  c: [1, 2]\n");
    fireEvent.click(screen.getByRole("button", { name: "YAML to JSON" }));
    expect(output().value).toBe('{\n  "a": {\n    "b": 1,\n    "c": [\n      1,\n      2\n    ]\n  }\n}');
    fireEvent.click(screen.getByRole("button", { name: "JSON to YAML" }));
    type("Input (JSON)", '{"a":{"b":[1,{"c":"yes"}]}}');
    expect(output().value).toBe('a:\n  b:\n    - 1\n    - c: "yes"');
    type("Input (JSON)", "{oops");
    expect(screen.getByRole("alert")).toHaveTextContent(/^Invalid JSON: /);
    expectNothingLeft();
  });
});

describe("Subnet Calculator", () => {
  it("fills in the subnet from CIDR or a mask and reports mistakes", () => {
    render(<SubnetCalculatorTool />);
    type("IPv4 address", "192.0.2.10/26");
    const rows = screen.getByLabelText("Subnet details");
    expect(within(rows).getByText("192.0.2.0/26")).toBeInTheDocument();
    expect(within(rows).getByText("192.0.2.63")).toBeInTheDocument();
    expect(within(rows).getByText("62")).toBeInTheDocument();
    type("IPv4 address", "192.0.2.10");
    expect(screen.getByRole("alert")).toHaveTextContent(/Enter a prefix length/);
    type("Prefix length or subnet mask", "255.255.255.128");
    expect(within(screen.getByLabelText("Subnet details")).getByText("0.0.0.127")).toBeInTheDocument();
    type("IPv4 address", "999.1.1.1");
    expect(screen.getByRole("alert")).toHaveTextContent(/valid IPv4 address/);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expectNothingLeft();
  });
});

describe("Time Zone Converter", () => {
  it("shows one instant in several zones, adds a preset and removes a row", async () => {
    render(<TimeZoneTool />);
    // Make the source zone UTC so the expected times do not depend on where the test runs.
    const source = screen.getByLabelText("In this time zone");
    fireEvent.change(source, { target: { value: "UTC" } });
    fireEvent.click(await screen.findByRole("option", { name: "UTC" }));
    type("Date and time", "2023-11-14T22:13");
    const table = screen.getByRole("table", { name: "Converted times" });
    const row = (zone: string): HTMLElement => within(table).getByRole("rowheader", { name: new RegExp(`^${zone}`) }).closest("tr") as HTMLElement;
    expect(within(row("Asia/Kolkata")).getByText("03:43")).toBeInTheDocument();
    expect(within(row("Asia/Kolkata")).getByText("+1 day")).toBeInTheDocument();
    expect(within(row("Asia/Kolkata")).getByText("UTC+05:30")).toBeInTheDocument();
    expect(within(row("America/New_York")).getByText("17:13")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sri Lanka" }));
    expect(within(row("Asia/Colombo")).getByText("03:43")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sri Lanka" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove Asia/Colombo" }));
    expect(within(table).queryByRole("rowheader", { name: /Asia\/Colombo/ })).not.toBeInTheDocument();

    type("Date and time", "");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a complete date and time.");
    expectNothingLeft();
  });
});

describe("Certificate Decoder: undecodable extensions", () => {
  const mutatedPem = (from: string, to: string): string => {
    const der = pemBlocks(RSA_CERT_PEM)[0].der;
    const hex = Array.from(der, (b) => b.toString(16).padStart(2, "0")).join("");
    expect(hex).toContain(from);
    const changed = Uint8Array.from(hex.replace(from, to).match(/../g) ?? [], (b) => parseInt(b, 16));
    return toPem(changed, "CERTIFICATE");
  };

  it("warns visibly and shows Basic Constraints as unknown rather than not-a-CA", async () => {
    render(<CertificateDecoderTool />);
    type("Certificate (PEM or Base64 DER)", mutatedPem("551d130101ff04023000", "551d130101ff04023001"));
    expect(await screen.findByText(/could not be decoded: Basic Constraints/)).toBeInTheDocument();
    const cert = screen.getByRole("region", { name: "Certificate" });
    expect(within(cert).getByText(/^Unknown: This extension could not be decoded\./)).toBeInTheDocument();
    expect(within(cert).queryByText(/Not a CA/)).not.toBeInTheDocument();
  });

  it("lists an undecodable SAN as such instead of leaving the section empty", async () => {
    render(<CertificateDecoderTool />);
    type("Certificate (PEM or Base64 DER)", mutatedPem("551d1104573055", "551d1104570455"));
    expect(await screen.findByText(/could not be decoded: Subject Alternative Name/)).toBeInTheDocument();
    const cert = screen.getByRole("region", { name: "Certificate" });
    expect(within(cert).getAllByText("This extension could not be decoded.").length).toBeGreaterThan(0);
  });
});

describe("Keystore Viewer", () => {
  const fileOf = (base64: string, name: string): File => new File([new Uint8Array(base64ToBytes(base64) as Uint8Array)], name);
  const choose = (file: File): void => {
    fireEvent.change(screen.getByLabelText("Choose keystore file"), { target: { files: [file] } });
  };

  it("lists a JKS truststore after checking the password, and wipes everything on Clear", async () => {
    render(<KeystoreViewerTool />);
    expect(screen.getByRole("button", { name: "Open keystore" })).toBeDisabled();
    choose(fileOf(TRUST_JKS_BASE64, "trust.jks"));
    expect(await screen.findByText("Selected: trust.jks")).toBeInTheDocument();
    expect(screen.getByLabelText("Store password")).toHaveAttribute("type", "password");
    type("Store password", STORE_PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Open keystore" }));
    expect(await screen.findByText(/^JKS keystore: 2 entries, 2 certificates\./)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Entry example-cert" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Entry example-root" })).toBeInTheDocument();
    expect(screen.queryByText(/No password was checked/)).not.toBeInTheDocument();
    expectNothingLeft();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByLabelText("Store password")).toHaveValue("");
    expect(screen.queryByRole("region", { name: "Keystore contents" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open keystore" })).toBeDisabled();
  });

  it("rejects a wrong password and explains a legacy PKCS#12 file", async () => {
    render(<KeystoreViewerTool />);
    choose(fileOf(AES_P12_BASE64, "store.p12"));
    await screen.findByText("Selected: store.p12");
    type("Store password", "nope-wrong");
    fireEvent.click(screen.getByRole("button", { name: "Open keystore" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong password, or the file has been modified.");

    type("Store password", STORE_PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Open keystore" }));
    expect(await screen.findByText("PKCS#12 keystore: 2 entries, 2 certificates, 1 private key (not shown).")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    choose(fileOf(LEGACY_P12_BASE64, "legacy.p12"));
    await screen.findByText("Selected: legacy.p12");
    fireEvent.click(screen.getByRole("button", { name: "Open keystore" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/legacy cipher \(3DES or RC2\)/);
    expect(screen.queryByRole("region", { name: "Keystore contents" })).not.toBeInTheDocument();
  });

  it("wipes the file bytes when the tool is closed", async () => {
    const fill = vi.spyOn(Uint8Array.prototype, "fill");
    const { unmount } = render(<KeystoreViewerTool />);
    choose(fileOf(TRUST_JKS_BASE64, "trust.jks"));
    await screen.findByText("Selected: trust.jks");
    fill.mockClear();
    unmount();
    expect(fill).toHaveBeenCalledWith(0);
  });
});
