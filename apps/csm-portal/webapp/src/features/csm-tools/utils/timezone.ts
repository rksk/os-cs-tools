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

/** Time zone maths on the browser's own Intl data (IANA zones, daylight saving included). */

export interface ZonePreset {
  id: string;
  label: string;
}

/** One-click zones. */
export const ZONE_PRESETS: ReadonlyArray<ZonePreset> = [
  { id: "UTC", label: "UTC" },
  { id: "America/Los_Angeles", label: "US Pacific" },
  { id: "America/New_York", label: "US Eastern" },
  { id: "Europe/London", label: "London" },
  { id: "Europe/Berlin", label: "Central Europe" },
  { id: "Asia/Colombo", label: "Sri Lanka" },
  { id: "Asia/Kolkata", label: "India" },
  { id: "Asia/Singapore", label: "Singapore" },
  { id: "Asia/Tokyo", label: "Tokyo" },
  { id: "Australia/Sydney", label: "Sydney" },
];

export function isValidZone(id: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: id });
    return true;
  } catch {
    return false;
  }
}

/** Every zone the browser knows, plus UTC. */
export function allZones(): string[] {
  const list = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return list.includes("UTC") ? list : ["UTC", ...list];
}

export function browserZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone && isValidZone(zone) ? zone : "UTC";
}

interface Fields {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function fieldsIn(utcMs: number, zone: string): Fields {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(zone, formatter);
  }
  const out: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(utcMs))) {
    if (part.type !== "literal") out[part.type] = Number(part.value);
  }
  return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute, second: out.second };
}

/** The zone's offset from UTC in minutes at that instant (east is positive). */
export function offsetMinutes(utcMs: number, zone: string): number {
  const f = fieldsIn(Math.floor(utcMs / 1000) * 1000, zone);
  const asUtc = Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

export interface LocalTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface ZonedResult {
  utcMs: number;
  /** True when that wall-clock time does not exist in the zone (a clock change skipped it); utcMs is the nearest valid instant. */
  skipped: boolean;
}

/** The instant a wall-clock time in `zone` refers to. In a repeated hour (clocks going back) the first occurrence is used. */
export function zonedTimeToUtc(local: LocalTime, zone: string): ZonedResult {
  const wall = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  // Try the offsets in force around that time and keep the first that maps back to the wall time.
  const candidates = new Set([offsetMinutes(wall - 24 * 3600000, zone), offsetMinutes(wall + 24 * 3600000, zone)]);
  const matches = [...candidates].map((o) => wall - o * 60000).filter((ms) => {
    const f = fieldsIn(ms, zone);
    return Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute) === wall;
  });
  if (matches.length > 0) return { utcMs: Math.min(...matches), skipped: false };
  // In a gap: the wall time was skipped. Use the offset from before the change.
  const before = offsetMinutes(wall - 24 * 3600000, zone);
  return { utcMs: wall - before * 60000, skipped: true };
}

export interface ZoneView {
  zone: string;
  /** "Tue, 14 Nov 2023" */
  date: string;
  /** "22:13" */
  time: string;
  /** "UTC+05:30" */
  offset: string;
  /** "IST", "EST", or "GMT+5:30" when the browser has no short name. */
  abbreviation: string;
  /** Whole calendar days from the reference zone's date: -1, 0, 1. */
  dayDifference: number;
}

export function offsetLabel(minutes: number): string {
  if (minutes === 0) return "UTC";
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

export function viewInZone(utcMs: number, zone: string, referenceZone: string): ZoneView {
  const f = fieldsIn(utcMs, zone);
  const ref = fieldsIn(utcMs, referenceZone);
  const abbreviation =
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
      .formatToParts(new Date(utcMs))
      .find((p) => p.type === "timeZoneName")?.value ?? "";
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short" }).format(new Date(utcMs));
  const month = new Intl.DateTimeFormat("en-GB", { timeZone: zone, month: "short" }).format(new Date(utcMs));
  const days = (Date.UTC(f.year, f.month - 1, f.day) - Date.UTC(ref.year, ref.month - 1, ref.day)) / 86400000;
  return {
    zone,
    date: `${weekday}, ${f.day} ${month} ${f.year}`,
    time: `${String(f.hour).padStart(2, "0")}:${String(f.minute).padStart(2, "0")}`,
    offset: offsetLabel(offsetMinutes(utcMs, zone)),
    abbreviation,
    dayDifference: days,
  };
}

/** "2026-12-23T14:30" for a datetime-local box, in the given zone. */
export function toLocalInputValue(utcMs: number, zone: string): string {
  const f = fieldsIn(utcMs, zone);
  const pad = (n: number, size = 2): string => String(n).padStart(size, "0");
  return `${pad(f.year, 4)}-${pad(f.month)}-${pad(f.day)}T${pad(f.hour)}:${pad(f.minute)}`;
}

/** Parses a datetime-local value; null when it is blank or malformed. */
export function parseLocalInput(value: string): LocalTime | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || hour > 23 || minute > 59) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1) return null;
  return { year, month, day, hour, minute };
}
