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
import {
  ZONE_PRESETS,
  allZones,
  isValidZone,
  offsetLabel,
  offsetMinutes,
  parseLocalInput,
  toLocalInputValue,
  viewInZone,
  zonedTimeToUtc,
} from "./timezone";

const T = Date.UTC(2023, 10, 14, 22, 13, 20); // 2023-11-14T22:13:20Z

describe("timezone", () => {
  it("knows offsets, including half-hour zones and daylight saving", () => {
    expect(offsetMinutes(T, "UTC")).toBe(0);
    expect(offsetMinutes(T, "Asia/Kolkata")).toBe(330);
    expect(offsetMinutes(T, "America/New_York")).toBe(-300);
    expect(offsetMinutes(Date.UTC(2024, 6, 1, 12), "America/New_York")).toBe(-240);
    expect(offsetMinutes(Date.UTC(2024, 6, 1, 12), "Europe/London")).toBe(60);
    expect(offsetMinutes(T, "Europe/London")).toBe(0);
    expect(offsetMinutes(T, "Australia/Sydney")).toBe(660);
  });

  it("formats the same instant in several zones with a day difference", () => {
    const kolkata = viewInZone(T, "Asia/Kolkata", "UTC");
    expect(kolkata).toMatchObject({ date: "Wed, 15 Nov 2023", time: "03:43", offset: "UTC+05:30", dayDifference: 1 });
    const newYork = viewInZone(T, "America/New_York", "UTC");
    expect(newYork).toMatchObject({ date: "Tue, 14 Nov 2023", time: "17:13", offset: "UTC-05:00", abbreviation: "EST", dayDifference: 0 });
    expect(viewInZone(T, "UTC", "Asia/Kolkata")).toMatchObject({ time: "22:13", offset: "UTC", dayDifference: -1 });
  });

  it("converts a wall-clock time in a zone to the right instant", () => {
    const local = { year: 2023, month: 11, day: 15, hour: 3, minute: 43 };
    expect(zonedTimeToUtc(local, "Asia/Kolkata")).toEqual({ utcMs: T - 20000, skipped: false });
    // Summer time: 09:00 in New York in July is 13:00 UTC.
    expect(zonedTimeToUtc({ year: 2024, month: 7, day: 1, hour: 9, minute: 0 }, "America/New_York")).toEqual({
      utcMs: Date.UTC(2024, 6, 1, 13, 0),
      skipped: false,
    });
  });

  it("flags a time that a clock change skipped, and takes the first of a repeated hour", () => {
    // 2024-03-10 02:30 does not exist in New York (clocks went 02:00 -> 03:00).
    const gap = zonedTimeToUtc({ year: 2024, month: 3, day: 10, hour: 2, minute: 30 }, "America/New_York");
    expect(gap.skipped).toBe(true);
    // 2024-11-03 01:30 happens twice in New York; the first is still daylight time (UTC-4).
    const repeated = zonedTimeToUtc({ year: 2024, month: 11, day: 3, hour: 1, minute: 30 }, "America/New_York");
    expect(repeated).toEqual({ utcMs: Date.UTC(2024, 10, 3, 5, 30), skipped: false });
  });

  it("round-trips the datetime-local value and rejects bad ones", () => {
    expect(toLocalInputValue(T, "Asia/Kolkata")).toBe("2023-11-15T03:43");
    expect(parseLocalInput("2023-11-15T03:43")).toEqual({ year: 2023, month: 11, day: 15, hour: 3, minute: 43 });
    expect(parseLocalInput("")).toBeNull();
    expect(parseLocalInput("2023-02-30T10:00")).toBeNull();
    expect(parseLocalInput("2023-13-01T10:00")).toBeNull();
  });

  it("validates zone names and offers the presets", () => {
    expect(isValidZone("Europe/Berlin")).toBe(true);
    expect(isValidZone("Mars/Olympus")).toBe(false);
    expect(ZONE_PRESETS.every((p) => isValidZone(p.id))).toBe(true);
    expect(allZones()).toEqual(expect.arrayContaining(["UTC", "Asia/Colombo", "America/New_York"]));
    expect(offsetLabel(-570)).toBe("UTC-09:30");
  });
});
