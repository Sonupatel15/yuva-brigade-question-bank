// Paper sets: how many distinct sets a paper can have, and how they are named.
// Shared by the server (validation, generation) and the browser (wizard hints).

/** Hard upper limit on sets per paper, whatever the permutation count allows. Keeps exports practical. */
export const maxPaperSets = 100;

/**
 * Set code for a zero-based index: 0 -> A, 25 -> Z, 26 -> AA, 27 -> AB ... (spreadsheet-style column names).
 */
export function setCode(index: number): string {
  let n = Math.max(0, Math.floor(index)) + 1;
  let code = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    code = String.fromCharCode(65 + rem) + code;
    n = Math.floor((n - 1) / 26);
  }
  return code;
}

/** Zero-based index of a set code: A -> 0, Z -> 25, AA -> 26 (inverse of {@link setCode}). */
export function setIndex(code: string): number {
  let n = 0;
  for (const char of code) n = n * 26 + (char.charCodeAt(0) - 64);
  return n - 1;
}

export function setCodes(count: number): string[] {
  return Array.from({ length: Math.max(0, count) }, (_, i) => setCode(i));
}

/** Sorts A..Z before AA..AZ (plain string order would put AA between A and B). */
export function compareSetCodes(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** n! capped at `cap` so large sections never overflow. */
export function factorialCapped(n: number, cap: number): number {
  let result = 1;
  for (let i = 2; i <= n; i++) {
    result *= i;
    if (result >= cap) return cap;
  }
  return result;
}

/**
 * The number of distinct sets a paper can have. Only the question order counts, not the option order:
 * MCQs always come first and descriptive questions second, and each section is ordered independently,
 * so the count of distinct papers is mcq! x descriptive!. The result is capped at `cap` (default {@link maxPaperSets}).
 */
export function maxDistinctSets(mcqCount: number, descriptiveCount: number, cap = maxPaperSets): number {
  const mcq = factorialCapped(Math.max(0, mcqCount), cap);
  if (mcq >= cap) return cap;
  return Math.min(cap, mcq * factorialCapped(Math.max(0, descriptiveCount), cap));
}

/** A readable explanation of the limit, e.g. "4 MCQs (4! = 24 orders) x 2 descriptive (2! = 2 orders) = 48". */
export function setLimitExplanation(mcqCount: number, descriptiveCount: number): string {
  const part = (n: number, noun: string) => {
    const f = factorialCapped(n, 1e15);
    return `${n} ${noun} (${n}! = ${f >= 1e15 ? "a very large number of" : f.toLocaleString("en")} order${f === 1 ? "" : "s"})`;
  };
  const limit = maxDistinctSets(mcqCount, descriptiveCount);
  const capped = limit >= maxPaperSets && maxDistinctSets(mcqCount, descriptiveCount, Number.MAX_SAFE_INTEGER) > maxPaperSets;
  return `${part(mcqCount, mcqCount === 1 ? "MCQ" : "MCQs")} x ${part(descriptiveCount, "descriptive")}`
    + ` allow ${capped ? `more than ${maxPaperSets}; the platform limit is ${maxPaperSets}` : limit} distinct set${limit === 1 ? "" : "s"}.`;
}

/** The k-th permutation (0-based, lexicographic) of 0..n-1. Only used for small n (n! fits easily). */
export function nthPermutation(n: number, k: number): number[] {
  const pool = Array.from({ length: n }, (_, i) => i);
  const result: number[] = [];
  let rest = k;
  for (let size = n; size > 0; size--) {
    const block = factorialCapped(size - 1, Number.MAX_SAFE_INTEGER);
    const index = Math.floor(rest / block);
    rest %= block;
    result.push(pool.splice(index, 1)[0]!);
  }
  return result;
}
