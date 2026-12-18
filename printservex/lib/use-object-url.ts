"use client";

import { useEffect, useMemo } from "react";

// A temporary link to a file the customer picked, so it can be shown before uploading.
// The link is freed when the file changes or the card is removed.
export function useObjectUrl(file: File | null | undefined, enabled = true): string | null {
  const url = useMemo(() => (file && enabled ? URL.createObjectURL(file) : null), [file, enabled]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  return url;
}
