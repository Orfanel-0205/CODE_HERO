// Finds real error messages in text read from your screen.
// This is plain code, not AI: it never invents errors. It only matches known error patterns.
// (A great first thing to write tests for in your testing phase!)

const ERROR_PATTERNS = [
  /\b[A-Z][A-Za-z]*(Error|Exception)\s*:/,                      // TypeError: ..., ValueError: ..., NullPointerException:
  /\bUncaught\b/,                                               // Uncaught TypeError (browser console)
  /\bTraceback \(most recent call last\)/,                      // Python
  /\bnpm (ERR!|error)\b/,                                       // npm
  /\b(Fatal|Parse) error\b/i,                                   // PHP
  /\berror TS\d{3,5}\b/,                                        // TypeScript
  /\bis not recognized as (an internal|the name of a cmdlet)/,  // Windows terminal: unknown command
  /\bCannot find module\b/,                                     // Node.js
  /\b\d+ (failing|failed)\b/,                                   // test runners: "2 failing"
  /^\s*FAIL\s/,                                                 // Jest / Vitest
];

/**
 * Looks for error lines in the screen text.
 * Returns { text, signature } or null when there's no error.
 * - text: the error lines plus a little context around them
 * - signature: a simplified version, used to avoid repeating the same error
 */
export function findErrors(lines, contextLines = 2) {
  const hits = [];
  lines.forEach((line, i) => {
    if (ERROR_PATTERNS.some((pattern) => pattern.test(line))) hits.push(i);
  });
  if (!hits.length) return null;

  const keep = new Set();
  for (const i of hits.slice(0, 3)) {
    for (let j = i - contextLines; j <= i + contextLines; j++) {
      if (j >= 0 && j < lines.length) keep.add(j);
    }
  }
  const text = [...keep].sort((a, b) => a - b).map((j) => lines[j]).join("\n");
  const signature = hits.map((i) => lines[i].toLowerCase().replace(/[^a-z]/g, "")).join("|");
  return { text, signature };
}
