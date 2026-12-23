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

import {
  Alert,
  Autocomplete,
  Box,
  Button,
  IconButton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@wso2/oxygen-ui";
import { X } from "@wso2/oxygen-ui-icons-react";
import { useMemo, useState, type ChangeEvent, type JSX } from "react";
import ToolPanel from "@features/csm-tools/components/ToolPanel";
import {
  ZONE_PRESETS,
  allZones,
  browserZone,
  parseLocalInput,
  toLocalInputValue,
  viewInZone,
  zonedTimeToUtc,
} from "@features/csm-tools/utils/timezone";

function initialZones(): string[] {
  return [...new Set([browserZone(), "UTC", "America/New_York", "Europe/London", "Asia/Kolkata"])];
}

function dayText(difference: number): string {
  if (difference === 0) return "Same day";
  const n = Math.abs(difference);
  return `${difference > 0 ? "+" : "-"}${n} day${n === 1 ? "" : "s"}`;
}

export default function TimeZoneTool(): JSX.Element {
  const [zones, setZones] = useState<string[]>(initialZones);
  const [sourceZone, setSourceZone] = useState<string>(browserZone);
  // The clock is read in event handlers and initialisers only, never during render.
  const [local, setLocal] = useState<string>(() => toLocalInputValue(Date.now(), browserZone()));
  const [picked, setPicked] = useState<string | null>(null);
  const options = useMemo(() => allZones(), []);

  const parsed = parseLocalInput(local);
  const converted = parsed ? zonedTimeToUtc(parsed, sourceZone) : null;
  const rows = converted ? zones.map((zone) => viewInZone(converted.utcMs, zone, sourceZone)) : [];

  const addZone = (zone: string | null): void => {
    if (zone && !zones.includes(zone)) setZones([...zones, zone]);
    setPicked(null);
  };

  return (
    <ToolPanel
      title="Time Zone Converter"
      description="Pick a date and time in one zone and see it in several others, with daylight saving applied for that date. It uses your browser's time zone data."
    >
      <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "flex-start" }}>
        <TextField
          label="Date and time"
          type="datetime-local"
          value={local}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setLocal(e.target.value)}
          slotProps={{ inputLabel: { shrink: true } }}
          sx={{ minWidth: 220 }}
        />
        <Autocomplete
          disableClearable
          options={options}
          value={sourceZone}
          onChange={(_, value: string) => setSourceZone(value)}
          sx={{ minWidth: 260 }}
          renderInput={(params) => <TextField {...params} label="In this time zone" />}
        />
        <Button
          variant="outlined"
          size="small"
          sx={{ mt: 1 }}
          onClick={() => setLocal(toLocalInputValue(Date.now(), sourceZone))}
        >
          Now
        </Button>
      </Box>
      {!parsed && (
        <Alert severity="warning" role="alert">
          Enter a complete date and time.
        </Alert>
      )}
      {converted?.skipped && (
        <Alert severity="warning">
          That time does not exist in {sourceZone} on that date (the clocks skip it). The nearest valid time is used.
        </Alert>
      )}
      <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center" }}>
        <Autocomplete
          options={options.filter((z) => !zones.includes(z))}
          value={picked}
          onChange={(_, value: string | null) => addZone(value)}
          sx={{ minWidth: 280 }}
          renderInput={(params) => <TextField {...params} label="Add a time zone" />}
        />
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }} role="group" aria-label="Quick add">
          {ZONE_PRESETS.map((preset) => (
            <Button key={preset.id} size="small" variant="outlined" disabled={zones.includes(preset.id)} onClick={() => addZone(preset.id)}>
              {preset.label}
            </Button>
          ))}
        </Box>
      </Box>
      {rows.length > 0 && (
        <TableContainer>
          <Table size="small" aria-label="Converted times">
            <TableHead>
              <TableRow>
                <TableCell>Time zone</TableCell>
                <TableCell>Time</TableCell>
                <TableCell>Date</TableCell>
                <TableCell>Offset</TableCell>
                <TableCell>Day</TableCell>
                <TableCell>
                  <Box component="span" sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
                    Remove
                  </Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.zone}>
                  <TableCell component="th" scope="row">
                    {row.zone}
                    {row.abbreviation && (
                      <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                        {row.abbreviation}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell sx={{ fontFamily: "monospace", fontWeight: 600 }}>{row.time}</TableCell>
                  <TableCell>{row.date}</TableCell>
                  <TableCell>{row.offset}</TableCell>
                  <TableCell>{dayText(row.dayDifference)}</TableCell>
                  <TableCell align="right">
                    <IconButton size="small" aria-label={`Remove ${row.zone}`} disabled={zones.length <= 1} onClick={() => setZones(zones.filter((z) => z !== row.zone))}>
                      <X size={16} aria-hidden />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </ToolPanel>
  );
}
