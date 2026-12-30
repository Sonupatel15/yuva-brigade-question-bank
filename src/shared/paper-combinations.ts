// Multiple-set papers with controlled similarity: each set draws its own combination of questions from the
// paper's question pool, and no two sets share more than a chosen percentage of their questions.
// Shared by the server (validation, generation) and the browser (wizard limits), so both agree exactly.

/** Upper limit on sets for a multiple-set paper (ordinary papers keep maxPaperSets). */
export const maxMultiSets = 500;
export const defaultMaxSimilarity = 30;

export interface MultiSetConfig {
  /** Questions of each section printed in every set. The pool is the paper's whole question list. */
  mcqPerSet: number;
  descriptivePerSet: number;
  /** Highest share (0 to 100) of one set's questions that may also appear in any other set, in any order. */
  maxSimilarity: number;
  /** Print "Set no. 2 of 500" on each paper. */
  printSetSerial: boolean;
  /** Print the similarity limit on each paper. */
  printSimilarity: boolean;
}

export interface CombinationPlan {
  mcqPool: number;
  descriptivePool: number;
  mcqPerSet: number;
  descriptivePerSet: number;
  maxSimilarity: number;
}

/** Indexes into the MCQ pool and the descriptive pool, both sorted ascending. */
export type Combination = { mcq: number[]; descriptive: number[] };

/**
 * Most questions any two sets may have in common. Similarity counts shared questions whatever their position,
 * so a question numbered 1 in one set and 15 in another is shared. Sets always differ by at least one question.
 */
export function allowedCommon(perSet: number, maxSimilarity: number): number {
  if (perSet <= 1) return 0;
  return Math.min(perSet - 1, Math.floor(perSet * maxSimilarity / 100 + 1e-9));
}

export function sharedPercent(common: number, perSet: number): number {
  return perSet > 0 ? Math.round(common * 100 / perSet) : 0;
}

/** n choose k, capped so large pools never overflow. */
export function binomialCapped(n: number, k: number, cap: number): number {
  if (k < 0 || k > n) return 0;
  const r = Math.min(k, n - k);
  let result = 1;
  for (let i = 1; i <= r; i++) {
    result = result * (n - r + i) / i;
    if (result >= cap) return cap;
  }
  return Math.round(result);
}

/**
 * Johnson bound: no family of k-question sets from v questions with at most t in common between any two can
 * have more than this many sets. It is a proof that a request is impossible; reaching it is not always possible.
 */
export function johnsonBound(v: number, k: number, t: number, cap: number): number {
  if (k <= 0 || k > v) return k === 0 ? 1 : 0;
  if (t >= k - 1) return binomialCapped(v, k, cap);
  if (t <= 0) return Math.min(cap, Math.floor(v / k));
  return Math.min(cap, Math.floor(v * johnsonBound(v - 1, k - 1, t - 1, cap) / k));
}

/** Fewest shared-question pairs possible when `uses` question slots are spread over `pool` questions. */
function leastPairs(pool: number, uses: number): number {
  if (pool <= 0) return 0;
  const r = Math.floor(uses / pool), extra = uses - r * pool;
  return (pool - extra) * r * (r - 1) / 2 + extra * (r + 1) * r / 2;
}

/**
 * Counting bound: S sets use every question about S x perSet / pool times, and each question used r times adds
 * r(r-1)/2 shared pairs. Those must fit within S(S-1)/2 pairs of sets with at most t shared questions each.
 */
function countingBound(plan: CombinationPlan, t: number, cap: number): number {
  let best = 1;
  for (let sets = 2; sets <= cap; sets++) {
    const pairs = leastPairs(plan.mcqPool, sets * plan.mcqPerSet) + leastPairs(plan.descriptivePool, sets * plan.descriptivePerSet);
    if (pairs > t * sets * (sets - 1) / 2) break;
    best = sets;
  }
  return best;
}

/** Theoretical upper limit for a plan: no arrangement of questions can give more sets than this. */
export function combinationUpperBound(plan: CombinationPlan, cap = maxMultiSets): number {
  if (!planIsValid(plan)) return 0;
  const k = plan.mcqPerSet + plan.descriptivePerSet;
  const t = allowedCommon(k, plan.maxSimilarity);
  const distinct = Math.min(cap, binomialCapped(plan.mcqPool, plan.mcqPerSet, cap) * binomialCapped(plan.descriptivePool, plan.descriptivePerSet, cap));
  return Math.min(distinct, johnsonBound(plan.mcqPool + plan.descriptivePool, k, t, cap), countingBound(plan, t, cap));
}

function planIsValid(plan: CombinationPlan): boolean {
  const ints = [plan.mcqPool, plan.descriptivePool, plan.mcqPerSet, plan.descriptivePerSet, plan.maxSimilarity];
  return ints.every((n) => Number.isInteger(n) && n >= 0) && plan.maxSimilarity <= 100
    && plan.mcqPerSet + plan.descriptivePerSet > 0
    && plan.mcqPerSet <= plan.mcqPool && plan.descriptivePerSet <= plan.descriptivePool;
}

/** Small, fast deterministic generator (mulberry32) so the browser and server build the same sets. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const attemptsPerSet = 8;

/**
 * Greedy variants tried in this fixed order. `noise` adds randomness to the choice of question; `spread` avoids
 * questions from sets the new set already shares questions with. No single variant suits every pool, so the
 * planner uses the first variant that reaches the requested count (or, for the maximum, the best one).
 */
const strategies: ReadonlyArray<{ noise: number; spread: number }> = [
  { noise: 0, spread: 1 }, { noise: 2, spread: 1 }, { noise: 0, spread: 0.3 }, { noise: 1, spread: 0.3 },
  { noise: 1, spread: 0 }, { noise: 3, spread: 0 }, { noise: 10, spread: 0 }, { noise: 0, spread: 0 },
];

/**
 * One greedy run: each new set takes low-use questions that keep every pair within the limit, stopping at the
 * first set it cannot complete. Deterministic, and sets are built one after another, so asking for N sets
 * returns the first N sets of a longer run.
 */
function greedyRun(plan: CombinationPlan, sets: number, strategy: { noise: number; spread: number }, salt: number): number[][] {
  const { mcqPool, descriptivePool, mcqPerSet, descriptivePerSet } = plan;
  const total = mcqPool + descriptivePool;
  const perSet = mcqPerSet + descriptivePerSet;
  const limit = allowedCommon(perSet, plan.maxSimilarity);
  const usage = new Int32Array(total);
  const members: number[][] = Array.from({ length: total }, () => []);
  const built: number[][] = [];
  while (built.length < sets) {
    let picked: number[] | undefined;
    for (let attempt = 0; attempt < attemptsPerSet && !picked; attempt++) picked = buildOne(built.length, attempt);
    if (!picked) break;
    for (const q of picked) {
      usage[q] = usage[q]! + 1;
      members[q]!.push(built.length);
    }
    built.push(picked);
  }
  return built;

  function buildOne(index: number, attempt: number): number[] | undefined {
    const random = generator(index * 7919 + attempt * 104729 + salt * 15485863 + 1);
    const noise = strategy.noise + attempt * 0.5;
    const common = new Int32Array(built.length);
    const penalty = new Float64Array(total);
    const blocked = new Uint8Array(total);
    const taken = new Uint8Array(total);
    const need = [mcqPerSet, descriptivePerSet];
    const block = (setIndex: number) => {
      for (const q of built[setIndex]!) blocked[q] = 1;
    };
    // With no overlap allowed, every question already used by a set is off limits from the start.
    if (limit === 0) for (let s = 0; s < built.length; s++) block(s);
    const picked: number[] = [];
    while (picked.length < perSet) {
      let best = -1, bestScore = Infinity;
      for (let q = 0; q < total; q++) {
        if (blocked[q] || taken[q] || need[q < mcqPool ? 0 : 1] === 0) continue;
        const score = usage[q]! + penalty[q]! + random() * noise;
        if (score < bestScore) {
          best = q;
          bestScore = score;
        }
      }
      if (best < 0) return undefined;
      taken[best] = 1;
      need[best < mcqPool ? 0 : 1]!--;
      picked.push(best);
      for (const s of members[best]!) {
        common[s] = common[s]! + 1;
        if (strategy.spread) for (const q of built[s]!) penalty[q] = penalty[q]! + strategy.spread;
        if (common[s] === limit) block(s);
      }
    }
    return picked;
  }
}

const toCombination = (plan: CombinationPlan) => (picked: number[]): Combination => ({
  mcq: picked.filter((q) => q < plan.mcqPool).sort((a, b) => a - b),
  descriptive: picked.filter((q) => q >= plan.mcqPool).map((q) => q - plan.mcqPool).sort((a, b) => a - b),
});

/**
 * Builds `sets` combinations in which every pair shares at most allowedCommon(k, maxSimilarity) questions.
 * Returns fewer (the most any variant reached) when the requested number cannot be built.
 */
export function planCombinations(plan: CombinationPlan, sets: number): Combination[] {
  const target = Math.min(sets, maxMultiSets);
  if (!planIsValid(plan) || target < 1) return [];
  let best: number[][] = [];
  for (const [index, strategy] of strategies.entries()) {
    const run = greedyRun(plan, target, strategy, index);
    if (run.length > best.length) best = run;
    if (best.length >= target) break;
  }
  return best.map(toCombination(plan));
}

/** The largest number of sets (up to maxMultiSets) the generator can build for this plan. */
export function maxCombinationSets(plan: CombinationPlan): number {
  return planCombinations(plan, maxMultiSets).length;
}

/** Highest share of questions this set has in common with any other set, in percent. */
export function setSimilarities(combinations: Combination[]): number[] {
  const members = { mcq: new Map<number, number[]>(), descriptive: new Map<number, number[]>() };
  combinations.forEach((combination, index) => {
    for (const section of ["mcq", "descriptive"] as const) {
      for (const q of combination[section]) {
        const list = members[section].get(q);
        if (list) list.push(index);
        else members[section].set(q, [index]);
      }
    }
  });
  const shared = new Int32Array(combinations.length);
  return combinations.map((combination, index) => {
    shared.fill(0);
    for (const section of ["mcq", "descriptive"] as const) {
      for (const q of combination[section]) for (const other of members[section].get(q)!) shared[other] = shared[other]! + 1;
    }
    shared[index] = 0;
    let most = 0;
    for (const n of shared) most = Math.max(most, n);
    return sharedPercent(most, combination.mcq.length + combination.descriptive.length);
  });
}

/** A readable explanation of the limit for the wizard and for server errors. */
export function combinationLimitExplanation(plan: CombinationPlan, possible = maxCombinationSets(plan)): string {
  const perSet = plan.mcqPerSet + plan.descriptivePerSet;
  const common = allowedCommon(perSet, plan.maxSimilarity);
  if (plan.mcqPerSet > plan.mcqPool || plan.descriptivePerSet > plan.descriptivePool) {
    return `Each set needs ${plan.mcqPerSet} MCQs and ${plan.descriptivePerSet} descriptive questions, but the pool has only ${plan.mcqPool} MCQs and ${plan.descriptivePool} descriptive questions.`;
  }
  const bound = combinationUpperBound(plan);
  return `With ${plan.mcqPool} MCQs and ${plan.descriptivePool} descriptive questions in the pool, ${perSet} questions per set`
    + ` (${plan.mcqPerSet} MCQ + ${plan.descriptivePerSet} descriptive) and at most ${plan.maxSimilarity}% similarity`
    + ` (no more than ${common} of ${perSet} questions in common between any two sets), ${possible} set${possible === 1 ? "" : "s"} can be generated`
    + (bound > possible ? ` (theoretical upper limit ${bound >= maxMultiSets ? `${maxMultiSets} or more` : bound})` : "")
    + ".";
}
