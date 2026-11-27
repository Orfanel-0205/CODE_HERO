// A tiny reporter for Node's test runner: one JSON line per test, so Kiritan can read results exactly.
// Used by exercises.js:  node --test --test-reporter=<this file> <tests>

export default async function* kiritanReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { name, nesting, details = {} } = event.data;
    if (details.type === "suite") continue;
    const failed = event.type === "test:fail";
    const error = details.error;
    const cause = error?.cause ?? error;
    const message = failed
      ? String(cause?.message ?? error?.message ?? "failed").split("\n").filter((l) => l.trim()).slice(0, 6).join("\n").slice(0, 500)
      : null;
    yield `${JSON.stringify({ ok: !failed, name, nesting, message })}\n`;
  }
}
