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

import { Box, Button, Paper, Typography } from "@wso2/oxygen-ui";
import { useRef, useState, type ChangeEvent, type DragEvent, type JSX } from "react";

interface FileDropZoneProps {
  /** What to drop, in a sentence: "Drop a certificate file here". */
  prompt: string;
  hint?: string;
  buttonLabel: string;
  /** Accessible name of the hidden file input. */
  inputLabel: string;
  accept?: string;
  /** Called with the chosen or dropped file. The file is read by the caller in this browser; it is never uploaded. */
  onFile: (file: File) => void;
}

/**
 * A drop target with a button as the keyboard-operable alternative. It only
 * hands the File to the caller: nothing is read, sent or kept here.
 */
export default function FileDropZone({ prompt, hint, buttonLabel, inputLabel, accept, onFile }: FileDropZoneProps): JSX.Element {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const over = (e: DragEvent): void => {
    e.preventDefault();
    setDragOver(true);
  };

  return (
    <Paper
      variant="outlined"
      onDragEnter={over}
      onDragOver={over}
      onDragLeave={(e: DragEvent) => {
        e.preventDefault();
        setDragOver(false);
      }}
      onDrop={(e: DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer?.files?.[0];
        if (file) onFile(file);
      }}
      sx={{
        p: 2.5,
        textAlign: "center",
        borderStyle: "dashed",
        borderColor: dragOver ? "primary.main" : "divider",
        bgcolor: dragOver ? "action.hover" : undefined,
      }}
    >
      <input
        ref={inputRef}
        type="file"
        hidden
        accept={accept}
        aria-label={inputLabel}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const file = e.target.files?.[0];
          if (file) onFile(file);
          // Allow choosing the same file again.
          e.target.value = "";
        }}
      />
      <Typography variant="body2">{prompt}</Typography>
      {hint && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mb: 1 }}>
          {hint}
        </Typography>
      )}
      <Box sx={{ mt: 1 }}>
        <Button variant="outlined" size="small" onClick={() => inputRef.current?.click()}>
          {buttonLabel}
        </Button>
      </Box>
    </Paper>
  );
}
