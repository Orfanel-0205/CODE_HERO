// The hint ladder, ENFORCED in code. A small AI ignores instructions sometimes,
// so whatever it writes is filtered to what the current level allows:
//   1 a guiding question   no code at all
//   2 the concept          no code at all
//   3 pseudocode           plain-English steps only; anything that parses as real JavaScript is removed
//   4 code with blanks     code blocks must contain ___ blanks, otherwise they're removed
//   5 full solution        only after you've tried (or explicitly confirmed)

import { looksLikeCode } from "./analysis.js";

export const LEVELS = {
  1: { name: "A guiding question", short: "Question" },
  2: { name: "The concept", short: "Concept" },
  3: { name: "Pseudocode", short: "Steps" },
  4: { name: "Code with blanks", short: "Blanks" },
  5: { name: "Full solution", short: "Solution" },
};

/** Removes anything above the allowed level. Returns { text, removed }. */
export function enforceLevel(text, level) {
  const source = String(text ?? "");
  if (level >= 5) return { text: source, removed: 0 };
  let removed = 0;
  const cut = (what) => {
    removed++;
    return `_(removed: ${what} isn't allowed at hint level ${level})_`;
  };
  let out = source.replace(/```([^\n`]*)\n?([\s\S]*?)```/g, (block, lang, body) => {
    if (level <= 2) return cut("code");
    if (level === 3) {
      const declaredCode = /^(js|javascript|jsx|ts|typescript|node)$/i.test(lang.trim());
      return declaredCode || looksLikeCode(body) ? cut("real code") : block;
    }
    return body.includes("___") ? block : cut("code without blanks");
  });
  // Long inline code that is real JavaScript is removed at levels 1-3 (short names like `total` are fine).
  if (level <= 3) {
    out = out.replace(/`([^`\n]{16,})`/g, (match, body) => (looksLikeCode(body) ? cut("code") : match));
  }
  return { text: out.trim(), removed };
}

/** Level 5 is allowed after a real attempt, or when the learner explicitly confirms. */
export function canShowSolution(problem, { confirmed = false } = {}) {
  return Boolean(problem) && (problem.attempts > 0 || confirmed);
}
