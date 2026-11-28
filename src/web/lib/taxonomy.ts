import { useEffect, useState } from "react";
import { get } from "./api";
import type { Taxonomy } from "./types";

let cache: Taxonomy | null = null;
const listeners = new Set<(t: Taxonomy) => void>();

/** Loads taxonomy once per page load; the API also answers with ETags (spec 7.5). */
export function useTaxonomy(): Taxonomy | null {
  const [t, setT] = useState<Taxonomy | null>(cache);
  useEffect(() => {
    listeners.add(setT);
    if (!cache) void refreshTaxonomy();
    return () => {
      listeners.delete(setT);
    };
  }, []);
  return t;
}

export async function refreshTaxonomy(): Promise<void> {
  try {
    cache = await get<Taxonomy>("/taxonomy");
    listeners.forEach((l) => l(cache as Taxonomy));
  } catch {
    /* page shows its own error */
  }
}
