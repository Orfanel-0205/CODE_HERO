// The fact-checker. It runs on every AI answer BEFORE you see or hear it.
// Small AI models sometimes invent error messages or say "it's fixed!" without checking.
// These rules catch that with plain code. They were added in Phase 1 (2026-11-10)
// after Kiritan made up "TypeError: ... reading 'print'" and said "We've fixed the error... Great job!"

const ERROR_NAME = String.raw`[A-Z][A-Za-z]*(?:Error|Exception)`;
const REAL_ERROR_NAME = /^[A-Z][a-z][A-Za-z]*(?:Error|Exception)$/;

// Ways an answer can CLAIM that an error happened (as opposed to predicting one might).
const ERROR_CLAIMS = [
  new RegExp(String.raw`\b(${ERROR_NAME})\s*:`, "g"),                       // "TypeError: Cannot read..."
  new RegExp(String.raw`\bUncaught\s+(${ERROR_NAME})`, "g"),                // "Uncaught TypeError"
  new RegExp(String.raw`\b(?:getting|got|seeing|see|shows?|showing|says|said|threw|throws|thrown|error (?:message )?is)\b[^.\n]{0,60}?\b(${ERROR_NAME})\b`, "gi"),
];

// Claims that the code is fixed or works. Only allowed when a check proved it.
// (The benchmark on 2026-11-10 found phrasings the first version missed, like
//  "Now the code runs without crashing. Good job fixing it!" from qwen2.5-coder.)
const FIXED_CLAIM = new RegExp([
  String.raw`\b(?:we|you|i)(?:'ve| have)?\s+(?:now\s+)?(?:fixed|solved|resolved)\b`,
  String.raw`\b(?:it|this|that|the (?:error|bug|problem|issue|code))(?:'s| is| has been)\s+(?:now\s+)?(?:fixed|solved|resolved|working|gone)\b`,
  String.raw`\b(?:works|working|runs) (?:perfectly |correctly |fine )?now\b`,
  String.raw`\bnow (?:the |your )?(?:code |program |file |it )?(?:runs|works|is working)\b`,
  String.raw`\b(?:code|program|file|it) (?:now )?runs without (?:crashing|any errors?|errors?|problems?)\b`,
  String.raw`\b(?:good|great|nice) (?:job|work) (?:on )?fixing\b`,
  String.raw`\bno (?:more )?errors? (?:now|anymore)\b`,
].join("|"), "i");

// "Once you've fixed it, run it again" and "see if it runs without errors" are instructions, not claims.
const CONDITIONAL = /^\s*["“]?(?:once|after|when|if|until|before|as soon as)\b|\b(?:see|check|test|verify|confirm|find out|make sure)\s+(?:if|whether|that)\b|\?\s*["”]?\s*$/i;

// "You changed it to console.log" is a claim about YOUR code. Checked against the real code.
const CHANGE_CLAIM = /\byou(?:'ve| have)?\s+(?:changed|replaced|switched|updated|swapped)\b[^.!?\n]*?\b(?:to|with)\s+`?([A-Za-z_$][\w$.]*)/gi;

// Praise with nothing behind it, dropped together with a removed claim.
const EMPTY_PRAISE = /^(?:great|good|nice|awesome|excellent|perfect|amazing|well done)(?: (?:job|work))?[!.]*$|^try running it again[^.!?]*[.!?]?$/i;

// Line prefixes to keep when sentences are removed ("FIX: ", "- ", "### B. Review").
const LINE_PREFIX = /^\s*(?:(?:[>*_-]+\s*)?(?:GOOD|FIX|HINT|TEST IT|SAY)\s*[*_]*\s*:\s*[*_]*\s*|#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)?/i;

/**
 * Removes invented errors and unchecked "it's fixed" claims.
 * - evidence: everything that really happened (your code, real output, screen text, your question).
 * - proven: true only if a check proved the code runs without errors.
 * Returns { text, notes } where notes explain what was removed.
 */
export function factCheck(answer, { evidence = "", proven = false } = {}) {
  let text = String(answer);
  const notes = [];
  const known = String(evidence).toLowerCase();

  const invented = new Set();
  const prose = withoutCodeBlocks(text);
  for (const pattern of ERROR_CLAIMS) {
    for (const match of prose.matchAll(pattern)) {
      const name = match[1];
      if (REAL_ERROR_NAME.test(name) && !known.includes(name.toLowerCase())) invented.add(name);
    }
  }
  if (invented.size) {
    const names = [...invented];
    text = dropSentences(text, (sentence) => names.some((name) => sentence.includes(name)));
    notes.push(`Removed a made-up error (${names.join(", ")}). It isn't in your code's real output or on your screen.`);
  }

  const madeUpChanges = new Set();
  for (const match of withoutCodeBlocks(text).matchAll(CHANGE_CLAIM)) {
    const target = match[1].replace(/\.$/, "");
    if (!known.includes(target.toLowerCase())) madeUpChanges.add(target);
  }
  if (madeUpChanges.size) {
    const targets = [...madeUpChanges];
    text = dropSentences(text, (sentence) => {
      CHANGE_CLAIM.lastIndex = 0;
      return [...sentence.matchAll(CHANGE_CLAIM)].some((m) => targets.includes(m[1].replace(/\.$/, "")));
    }, { dropEmptyPraise: true });
    notes.push(`Removed a claim that you changed your code to use ${targets.join(", ")}. Your code doesn't contain that.`);
  }

  if (!proven) {
    let removed = false;
    text = dropSentences(text, (sentence) => {
      if (FIXED_CLAIM.test(sentence) && !CONDITIONAL.test(sentence)) {
        removed = true;
        return true;
      }
      return false;
    }, { dropEmptyPraise: true });
    if (removed) notes.push("Removed a claim that it's fixed or working. Nothing has checked that yet, so run your code to find out.");
  }

  return { text: tidy(text), notes };
}

/**
 * Small models sometimes copy the prompt's line-number format into their code ("  3|   return x;"),
 * which turns valid code into a syntax error. This strips those numbers from code blocks.
 * (Found with the real AI on 2026-11-11: a correct level-5 solution failed its check because of it.)
 */
export function stripCopiedLineNumbers(answer) {
  return String(answer).replace(/```([^\n]*)\n([\s\S]*?)```/g, (block, lang, body) => {
    const lines = body.split("\n").filter((l) => l.trim());
    const numbered = lines.filter((l) => /^\s*\d+\s?\|/.test(l)).length;
    if (!lines.length || numbered / lines.length < 0.6) return block;
    return `\`\`\`${lang}\n${body.replace(/^\s*\d+\s?\| ?/gm, "")}\`\`\``;
  });
}

/** Learning Mode: hide long code blocks so you write the solution yourself. Short snippets stay. */
export function hideLongCode(answer, maxLines = 3) {
  let hidden = 0;
  const text = String(answer).replace(/```[^\n]*\n([\s\S]*?)```/g, (block, body) => {
    if (body.trim().split("\n").length <= maxLines) return block;
    hidden++;
    return "_(Code hidden in Learning Mode. Try it yourself first, or press 🧾 Full review to see complete code.)_";
  });
  return { text, hidden };
}

function withoutCodeBlocks(text) {
  return text.replace(/```[\s\S]*?```/g, " ");
}

// Removes whole sentences that match, line by line, never touching code blocks or line labels.
function dropSentences(text, shouldDrop, { dropEmptyPraise = false } = {}) {
  let inCode = false;
  const out = [];
  for (const line of text.split("\n")) {
    if (line.trim().startsWith("```")) {
      inCode = !inCode;
      out.push(line);
      continue;
    }
    if (inCode) {
      out.push(line);
      continue;
    }
    const prefix = line.match(LINE_PREFIX)?.[0] ?? "";
    const sentences = line.slice(prefix.length).split(/(?<=[.!?])\s+/);
    let droppedAny = false;
    let kept = sentences.filter((sentence) => {
      if (sentence.trim() && shouldDrop(sentence)) {
        droppedAny = true;
        return false;
      }
      return true;
    });
    if (!droppedAny) {
      out.push(line);
      continue;
    }
    if (dropEmptyPraise) kept = kept.filter((s) => !EMPTY_PRAISE.test(s.trim().replace(/^["“]|["”]$/g, "")));
    const rest = kept.join(" ").trim();
    if (rest || prefix.trim()) out.push(`${prefix}${rest}`);
  }
  return out.join("\n");
}

function tidy(text) {
  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
