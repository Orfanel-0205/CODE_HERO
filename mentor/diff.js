// A small line-by-line diff, to show exactly what Kiritan wants to change before you accept it.
// It uses the "longest common subsequence" idea: keep the most lines that didn't change,
// and mark the rest as removed (-) or added (+). Fine for beginner-sized files.

const MAX_CELLS = 4_000_000; // above this (about 2000 × 2000 lines) we just show "replaced"

/** Returns the changes as [{ type: "same" | "add" | "del", text, oldLine, newLine }]. */
export function diffLines(before, after) {
  const a = splitLines(before);
  const b = splitLines(after);
  if (a.length * b.length > MAX_CELLS) {
    return [
      ...a.map((text, i) => ({ type: "del", text, oldLine: i + 1, newLine: null })),
      ...b.map((text, i) => ({ type: "add", text, oldLine: null, newLine: i + 1 })),
    ];
  }
  // lcs[i][j] = how many lines a[i..] and b[j..] have in common (in order)
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ type: "same", text: a[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      ops.push({ type: "del", text: a[i], oldLine: i + 1, newLine: null }); // removed lines come first
      i++;
    } else {
      ops.push({ type: "add", text: b[j], oldLine: null, newLine: j + 1 });
      j++;
    }
  }
  return ops;
}

/** Only the changed parts, with a few unchanged lines around each one. Gaps become { type: "gap" }. */
export function diffHunks(ops, context = 2) {
  const keep = new Set();
  ops.forEach((op, index) => {
    if (op.type === "same") return;
    for (let k = Math.max(0, index - context); k <= Math.min(ops.length - 1, index + context); k++) keep.add(k);
  });
  const out = [];
  let skipped = 0;
  ops.forEach((op, index) => {
    if (keep.has(index)) {
      if (skipped) out.push({ type: "gap", count: skipped });
      skipped = 0;
      out.push(op);
    } else {
      skipped++;
    }
  });
  if (skipped && out.length) out.push({ type: "gap", count: skipped });
  return out;
}

export function diffStats(ops) {
  return { added: ops.filter((o) => o.type === "add").length, removed: ops.filter((o) => o.type === "del").length };
}

function splitLines(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  if (!t) return [];
  return (t.endsWith("\n") ? t.slice(0, -1) : t).split("\n");
}
