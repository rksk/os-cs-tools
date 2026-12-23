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

import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import KeystoreViewerTool from "./KeystoreViewerTool";
import { readFileBytes } from "@features/csm-tools/utils/files";
import { readKeystore, type KeystoreContents } from "@features/csm-tools/utils/keystore";
import type { ToolResult } from "@features/csm-tools/utils/result";

vi.mock("@features/csm-tools/utils/files", () => ({ readFileBytes: vi.fn() }));
vi.mock("@features/csm-tools/utils/keystore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@features/csm-tools/utils/keystore")>()),
  readKeystore: vi.fn(),
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const readFile = vi.mocked(readFileBytes);
const open = vi.mocked(readKeystore);
const contents: ToolResult<KeystoreContents> = { ok: true, value: { format: "JKS", entries: [], passwordChecked: true } };
const bytesOf = (...values: number[]): Uint8Array => Uint8Array.from(values);

const choose = (name: string): void => {
  fireEvent.change(screen.getByLabelText("Choose keystore file"), { target: { files: [new File([new Uint8Array(1)], name)] } });
};
const clickOpen = (): void => {
  fireEvent.click(screen.getByRole("button", { name: /Open keystore|Opening/ }));
};

beforeEach(() => {
  readFile.mockReset();
  open.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("Keystore Viewer: overlapping runs", () => {
  it("ignores a slow file read that was replaced by a newer choice, and zeroes its bytes", async () => {
    const slow = deferred<ToolResult<Uint8Array>>();
    const slowBytes = bytesOf(1, 2, 3);
    readFile.mockReturnValueOnce(slow.promise);
    readFile.mockResolvedValueOnce({ ok: true, value: bytesOf(9, 9) });
    render(<KeystoreViewerTool />);
    choose("slow.jks");
    choose("fast.jks");
    expect(await screen.findByText("Selected: fast.jks")).toBeInTheDocument();
    await act(async () => {
      slow.resolve({ ok: true, value: slowBytes });
      await slow.promise;
    });
    expect(screen.getByText("Selected: fast.jks")).toBeInTheDocument();
    expect(screen.queryByText("Selected: slow.jks")).not.toBeInTheDocument();
    expect(Array.from(slowBytes)).toEqual([0, 0, 0]);
  });

  it("does not select a file whose read finishes after Clear, and zeroes its bytes", async () => {
    const slow = deferred<ToolResult<Uint8Array>>();
    const slowBytes = bytesOf(4, 5, 6);
    readFile.mockReturnValueOnce(slow.promise);
    render(<KeystoreViewerTool />);
    choose("slow.jks");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await act(async () => {
      slow.resolve({ ok: true, value: slowBytes });
      await slow.promise;
    });
    expect(screen.queryByText(/Selected:/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open keystore" })).toBeDisabled();
    expect(Array.from(slowBytes)).toEqual([0, 0, 0]);
  });

  it("publishes nothing for a slow open that was cleared, and aborts its work", async () => {
    readFile.mockResolvedValueOnce({ ok: true, value: bytesOf(1, 2, 3, 4) });
    const slow = deferred<ToolResult<KeystoreContents>>();
    open.mockReturnValueOnce(slow.promise);
    render(<KeystoreViewerTool />);
    choose("store.p12");
    await screen.findByText("Selected: store.p12");
    clickOpen();
    const signal = open.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(signal.aborted).toBe(true);
    await act(async () => {
      slow.resolve(contents);
      await slow.promise;
    });
    expect(screen.queryByRole("region", { name: "Keystore contents" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open keystore" })).toBeDisabled();
  });

  it("publishes nothing for a slow open when another file was chosen meanwhile", async () => {
    readFile.mockResolvedValueOnce({ ok: true, value: bytesOf(1, 2, 3, 4) });
    readFile.mockResolvedValueOnce({ ok: true, value: bytesOf(5, 6, 7, 8) });
    const slow = deferred<ToolResult<KeystoreContents>>();
    open.mockReturnValueOnce(slow.promise);
    render(<KeystoreViewerTool />);
    choose("one.jks");
    await screen.findByText("Selected: one.jks");
    clickOpen();
    choose("two.jks");
    await screen.findByText("Selected: two.jks");
    await act(async () => {
      slow.resolve(contents);
      await slow.promise;
    });
    expect(screen.queryByRole("region", { name: "Keystore contents" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open keystore" })).toBeEnabled();
  });

  it("a newer open supersedes an older one", async () => {
    readFile.mockResolvedValueOnce({ ok: true, value: bytesOf(1, 2, 3, 4) });
    const first = deferred<ToolResult<KeystoreContents>>();
    open.mockReturnValueOnce(first.promise);
    open.mockResolvedValueOnce({ ok: true, value: { format: "PKCS#12", entries: [], passwordChecked: true } });
    render(<KeystoreViewerTool />);
    choose("one.p12");
    await screen.findByText("Selected: one.p12");
    clickOpen();
    const firstSignal = open.mock.calls[0][2] as AbortSignal;
    // The Open button is disabled while busy, so submit the form the way Enter in the password box would.
    fireEvent.submit(screen.getByLabelText("Store password").closest("form") as HTMLFormElement);
    expect(firstSignal.aborted).toBe(true);
    expect(await screen.findByText(/^PKCS#12 keystore: 0 entries/)).toBeInTheDocument();
    await act(async () => {
      first.resolve(contents);
      await first.promise;
    });
    expect(screen.getByText(/^PKCS#12 keystore: 0 entries/)).toBeInTheDocument();
    expect(screen.queryByText(/^JKS keystore/)).not.toBeInTheDocument();
  });

  it("aborts an open in flight and publishes nothing when the tool is closed", async () => {
    const error = vi.spyOn(console, "error");
    readFile.mockResolvedValueOnce({ ok: true, value: bytesOf(1, 2, 3, 4) });
    const slow = deferred<ToolResult<KeystoreContents>>();
    open.mockReturnValueOnce(slow.promise);
    const { unmount } = render(<KeystoreViewerTool />);
    choose("store.jks");
    await screen.findByText("Selected: store.jks");
    clickOpen();
    const signal = open.mock.calls[0][2] as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      slow.resolve(contents);
      await slow.promise;
    });
    await waitFor(() => expect(error).not.toHaveBeenCalled());
  });
});
