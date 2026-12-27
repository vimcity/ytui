import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "./storage.js";

export const HISTORY_LIMIT = 100;

const path = (directory: string) => join(directory, "search-history.json");

export const loadSearchHistory = (directory: string): string[] => {
  try {
    const data = JSON.parse(readFileSync(path(directory), "utf8")) as unknown;
    if (
      !data ||
      typeof data !== "object" ||
      !Array.isArray((data as { queries?: unknown }).queries)
    )
      return [];
    return (data as { queries: unknown[] }).queries
      .filter(
        (query): query is string =>
          typeof query === "string" && query.trim().length > 0 && query.length <= 300,
      )
      .slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
};

export const appendSearchHistory = (directory: string, query: string): string[] => {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > 300) return loadSearchHistory(directory);
  const next = [
    trimmed,
    ...loadSearchHistory(directory).filter((entry) => entry !== trimmed),
  ].slice(0, HISTORY_LIMIT);
  atomicWrite(path(directory), `${JSON.stringify({ queries: next }, null, 2)}\n`);
  return next;
};

// Substring recall first, then most-recent; empty input recalls the full recent list.
export const matchSearchHistory = (history: string[], input: string): string[] => {
  const query = input.trim().toLowerCase();
  if (!query) return history;
  return history.filter((entry) => entry.toLowerCase().includes(query));
};
