import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedCommon, combinationLimitExplanation, combinationUpperBound, maxCombinationSets, maxMultiSets, planCombinations, setSimilarities,
  type Combination, type CombinationPlan,
} from "../../shared/paper-combinations.ts";
import { setCode, setIndex } from "../../shared/paper-sets.ts";

const plan = (mcqPool: number, descriptivePool: number, mcqPerSet: number, descriptivePerSet: number, maxSimilarity: number): CombinationPlan =>
  ({ mcqPool, descriptivePool, mcqPerSet, descriptivePerSet, maxSimilarity });

function largestShared(sets: Combination[]): number {
  let most = 0;
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      const shared = sets[i]!.mcq.filter((q) => sets[j]!.mcq.includes(q)).length
        + sets[i]!.descriptive.filter((q) => sets[j]!.descriptive.includes(q)).length;
      most = Math.max(most, shared);
    }
  }
  return most;
}

/** Exact maximum by exhaustive search, for tiny MCQ-only pools. */
function exactMaximum(pool: number, perSet: number, limit: number): number {
  const all: number[][] = [];
  const build = (start: number, current: number[]) => {
    if (current.length === perSet) return void all.push([...current]);
    for (let q = start; q < pool; q++) build(q + 1, [...current, q]);
  };
  build(0, []);
  const compatible = (a: number[], b: number[]) => a.filter((q) => b.includes(q)).length <= limit;
  let best = 0;
  const search = (from: number, chosen: number[][]) => {
    best = Math.max(best, chosen.length);
    if (chosen.length + (all.length - from) <= best) return;
    for (let i = from; i < all.length; i++) {
      if (chosen.every((set) => compatible(set, all[i]!))) search(i + 1, [...chosen, all[i]!]);
    }
  };
  search(0, []);
  return best;
}

test("similarity counts shared questions, and sets always differ by one question", () => {
  assert.equal(allowedCommon(20, 30), 6);
  assert.equal(allowedCommon(10, 0), 0);
  assert.equal(allowedCommon(10, 100), 9, "100% still needs different combinations");
  assert.equal(allowedCommon(1, 100), 0);
  assert.equal(allowedCommon(3, 34), 1, "rounds down, never above the limit");
});

test("every planned set respects the similarity limit, the per-set counts and is distinct", () => {
  const cases = [plan(100, 0, 20, 0, 30), plan(40, 10, 10, 2, 0), plan(30, 10, 8, 2, 40), plan(10, 0, 5, 0, 100), plan(120, 0, 30, 0, 30)];
  for (const p of cases) {
    const sets = planCombinations(p, maxMultiSets);
    assert.ok(sets.length >= 1, JSON.stringify(p));
    assert.ok(largestShared(sets) <= allowedCommon(p.mcqPerSet + p.descriptivePerSet, p.maxSimilarity), JSON.stringify(p));
    assert.equal(new Set(sets.map((s) => `${s.mcq.join()}|${s.descriptive.join()}`)).size, sets.length);
    for (const set of sets) {
      assert.equal(set.mcq.length, p.mcqPerSet);
      assert.equal(set.descriptive.length, p.descriptivePerSet);
      assert.ok(set.mcq.every((q) => q >= 0 && q < p.mcqPool) && set.descriptive.every((q) => q >= 0 && q < p.descriptivePool));
    }
    assert.ok(Math.max(...setSimilarities(sets)) <= p.maxSimilarity);
  }
});

test("the maximum is deterministic, reachable, and no higher than the theoretical limit", () => {
  const p = plan(60, 10, 15, 2, 30);
  const most = maxCombinationSets(p);
  assert.equal(maxCombinationSets(p), most, "browser and server get the same number");
  assert.equal(planCombinations(p, most).length, most, "the maximum can always be generated");
  assert.equal(planCombinations(p, most + 1).length, most, "one more cannot");
  assert.deepEqual(planCombinations(p, 3), planCombinations(p, most).slice(0, 3), "asking for fewer gives the first sets of a longer run");
  assert.ok(most <= combinationUpperBound(p));
  assert.equal(maxCombinationSets(plan(40, 10, 10, 2, 0)), 4, "no overlap: disjoint sets, limited by the pool");
  assert.equal(maxCombinationSets(plan(5, 0, 6, 0, 50)), 0, "a set larger than the pool is impossible");
  assert.match(combinationLimitExplanation(plan(5, 0, 6, 0, 50)), /pool has only 5 MCQs/);
  assert.equal(maxCombinationSets(plan(200, 50, 40, 10, 30)), maxMultiSets, "large pools reach the 500-set limit");
});

test("the theoretical upper limit is never below the true maximum", () => {
  for (const [pool, perSet, similarity] of [[7, 3, 34], [6, 3, 34], [6, 2, 0], [7, 3, 0], [6, 3, 67]] as const) {
    const p = plan(pool, 0, perSet, 0, similarity);
    const exact = exactMaximum(pool, perSet, allowedCommon(perSet, similarity));
    assert.ok(maxCombinationSets(p) <= exact, `planner within the true maximum for ${pool}/${perSet}/${similarity}%`);
    assert.ok(combinationUpperBound(p) >= exact, `bound ${combinationUpperBound(p)} >= exact ${exact} for ${pool}/${perSet}/${similarity}%`);
  }
  assert.equal(combinationUpperBound(plan(60, 0, 20, 0, 30)), 21, "counting bound for a tight pool");
});

test("set codes map back to their index", () => {
  for (const index of [0, 25, 26, 99, 499]) assert.equal(setIndex(setCode(index)), index);
  assert.equal(setCode(maxMultiSets - 1), "SF", "500 sets fit the three-letter set code limit");
});
