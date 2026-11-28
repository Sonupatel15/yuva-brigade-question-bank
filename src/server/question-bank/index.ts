import type { Router } from "../core.ts";
import { registerImports } from "./imports.ts";
import { registerQuestions } from "./questions.ts";
import { registerTaxonomy } from "./taxonomy.ts";
export type { QuestionView } from "./questions.ts";
export { generationFilters, getQuestion, questionsByIds, updateQuestion } from "./questions.ts";
export { validateQuestionInput } from "./validation.ts";

export function registerBank(router: Router): void {
  registerTaxonomy(router);
  registerQuestions(router);
  registerImports(router);
}
