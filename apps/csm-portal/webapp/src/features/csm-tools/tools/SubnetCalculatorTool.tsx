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

import { Alert, Box, Button, Stack, TextField } from "@wso2/oxygen-ui";
import { useMemo, useState, type ChangeEvent, type JSX } from "react";
import ToolPanel from "@features/csm-tools/components/ToolPanel";
import ValueRow from "@features/csm-tools/components/ValueRow";
import { calculateSubnet } from "@features/csm-tools/utils/subnet";

export default function SubnetCalculatorTool(): JSX.Element {
  const [address, setAddress] = useState("");
  const [prefix, setPrefix] = useState("");
  const result = useMemo(() => (address.trim() ? calculateSubnet(address, prefix) : null), [address, prefix]);
  const subnet = result?.ok ? result.value : null;

  return (
    <ToolPanel
      title="IP / Subnet Calculator"
      description="IPv4 network, broadcast, host range and masks from an address and a prefix length (24) or subnet mask (255.255.255.0). You can also type 192.0.2.10/24 in the address box."
    >
      <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "flex-start" }}>
        <TextField
          label="IPv4 address"
          value={address}
          placeholder="192.0.2.10"
          onChange={(e: ChangeEvent<HTMLInputElement>) => setAddress(e.target.value)}
          slotProps={{ htmlInput: { spellCheck: false, autoComplete: "off", inputMode: "decimal" } }}
          sx={{ minWidth: 220 }}
        />
        <TextField
          label="Prefix length or subnet mask"
          value={prefix}
          placeholder="24 or 255.255.255.0"
          onChange={(e: ChangeEvent<HTMLInputElement>) => setPrefix(e.target.value)}
          slotProps={{ htmlInput: { spellCheck: false, autoComplete: "off" } }}
          sx={{ minWidth: 240 }}
        />
        <Button size="small" color="error" variant="text" disabled={!address && !prefix} onClick={() => { setAddress(""); setPrefix(""); }} sx={{ mt: 1 }}>
          Clear
        </Button>
      </Box>
      {result && !result.ok && (
        <Alert severity="error" role="alert">
          {result.error}
        </Alert>
      )}
      {subnet && (
        <Stack spacing={1} aria-label="Subnet details">
          <ValueRow label="Network" value={`${subnet.network}/${subnet.prefix}`} copyLabel="Copy network" />
          <ValueRow label="Subnet mask" value={subnet.mask} copyLabel="Copy subnet mask" />
          <ValueRow label="Wildcard mask" value={subnet.wildcard} copyLabel="Copy wildcard mask" />
          <ValueRow label="Broadcast" value={subnet.broadcast} copyLabel="Copy broadcast address" />
          <ValueRow label="First host" value={subnet.firstHost} copyLabel="Copy first host" />
          <ValueRow label="Last host" value={subnet.lastHost} copyLabel="Copy last host" />
          <ValueRow label="Usable hosts" value={subnet.usableHosts.toLocaleString("en-US")} copyLabel="Copy usable hosts" />
          <ValueRow label="Total addresses" value={subnet.totalAddresses.toLocaleString("en-US")} copyLabel="Copy total addresses" />
          <ValueRow label="Address class" value={subnet.addressClass} copyLabel="Copy address class" />
          <ValueRow label="Type" value={subnet.scope} copyLabel="Copy address type" />
          <ValueRow label="Address (binary)" value={subnet.binary.address} copyLabel="Copy address in binary" />
          <ValueRow label="Mask (binary)" value={subnet.binary.mask} copyLabel="Copy mask in binary" />
          <ValueRow label="Network (binary)" value={subnet.binary.network} copyLabel="Copy network in binary" />
        </Stack>
      )}
    </ToolPanel>
  );
}
