// M0: finding and hiding secrets. Every fake secret is BUILT AT RUNTIME, so this file never contains
// key-shaped text (scanners and GitHub would flag it, and it would teach the wrong habit).

import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";

import {
  scanSecrets, redactSecrets, placeholderSecrets, containsPlaceholder, registerKnownSecrets, clearKnownSecrets,
  isSecretFileName, redactHomePath, isPlaceholderValue,
  forgetKnownSecrets, knownSecretsFromEnv, protectMessages, PLACEHOLDER_RULE, moveSecretsToEnv, scrubText, scrubDeep, toEnvName, withArticle,
  proseSecretValues,
} from "../privacy.js";
import * as prompts from "../prompts.js";

// Fake credentials, assembled from pieces. Never real, never stored as one literal.
const rnd = (n, chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789") => Array.from({ length: n }, (_, i) => chars[(i * 7 + 3) % chars.length]).join("");
const F = {
  groq: ["gsk", rnd(52)].join("_"),
  openai: ["sk", "proj", rnd(48)].join("-"),
  anthropic: ["sk", "ant", "api03", rnd(60)].join("-"),
  hf: ["hf", rnd(34)].join("_"),
  github: ["ghp", rnd(36)].join("_"),
  aws: ["AKIA", rnd(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")].join(""),
  awsSecret: rnd(40, "ABCDEFGHIJabcdefghij0123456789/+"),
  google: ["AIza", rnd(35)].join(""),
  slack: ["xoxb", "1234567890", rnd(24)].join("-"),
  stripe: ["sk", "live", rnd(24)].join("_"),
  jwt: [["ey", "J", rnd(20)].join(""), ["ey", "J", rnd(30)].join(""), rnd(43)].join("."),
  password: ["Tiger", "2026", "x"].join(""),
};
const PEM = ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + "\n" + rnd(64) + "\n" + rnd(64) + "\n" + ["-----END", "PRIVATE KEY-----"].join(" ");
const noSecretLeft = (text) => Object.values(F).every((v) => !text.includes(v)) && !text.includes(rnd(64));

test("every provider key format is found by line, and the finding never contains the value", () => {
  const text = Object.entries(F).filter(([k]) => !["awsSecret", "password"].includes(k)).map(([k, v]) => `${k} = ${v}`).join("\n");
  const findings = scanSecrets(text);
  const rules = findings.map((f) => f.rule);
  for (const r of ["groq-key", "openai-key", "anthropic-key", "huggingface-token", "github-token", "aws-access-key", "google-api-key", "slack-token", "stripe-key", "jwt"]) {
    assert.ok(rules.includes(r), `missing ${r}: ${JSON.stringify(rules)}`);
  }
  assert.ok(noSecretLeft(JSON.stringify(findings)), "findings hold no values");
  assert.ok(findings.every((f) => Number.isInteger(f.line)));
});

test("redaction is one-way and keeps the text useful (the URL host stays, the password goes)", () => {
  const url = `postgres://shop:${F.password}@localhost:5432/shop`;
  const out = redactSecrets(`connecting to ${url}`);
  assert.equal(out.text, "connecting to postgres://shop:[secret hidden: password in a connection URL]@localhost:5432/shop");
  assert.equal(out.count, 1);
  assert.deepEqual(out.rules, ["url-password"]);
});

test("URLs: many schemes, URL-encoded passwords, ':' inside the password, IPv6 hosts", () => {
  const pw = F.password;
  const urls = [
    `mysql://root:${pw}@db:3306/app`,
    `mongodb+srv://admin:${pw}@cluster0.example.net/test`,
    `redis://default:${pw}@127.0.0.1:6379`,
    `amqp://guest:${pw}@rabbit/vhost`,
    `https://user:${pw}%40home@api.example.com/x`,
    `postgresql://me:pa:${pw}@[::1]:5432/db`,
  ];
  for (const url of urls) {
    const r = redactSecrets(url);
    assert.ok(!r.text.includes(pw), `password left in: ${r.text}`);
    assert.match(r.text, /@/, "the rest of the URL stays readable");
  }
});

test("multi-line secrets: a real PEM block and a JSON-escaped one (\\n inside a string)", () => {
  const real = redactSecrets(`key file:\n${PEM}\nend`).text;
  assert.ok(!real.includes(rnd(64)) && real.includes("[secret hidden: private key]") && real.endsWith("end"));
  const escaped = JSON.stringify({ privateKey: PEM });
  const r = redactSecrets(escaped).text;
  assert.ok(!r.includes(rnd(64)), `escaped key body left: ${r}`);
  const truncated = redactSecrets(PEM.split("\n").slice(0, 2).join("\n")).text;
  assert.ok(!truncated.includes(rnd(64)), "a key without its END line is still hidden");
});

test("nested secrets: JSON inside a log line inside JSON, three levels deep", () => {
  const inner = JSON.stringify({ config: { db: { password: F.password, url: `postgres://u:${F.password}@h/d` } }, auth: `Bearer ${F.jwt}` });
  const logLine = JSON.stringify({ level: "error", msg: `request failed: ${inner}` });
  const outer = JSON.stringify({ entries: [logLine] });
  const r = redactSecrets(outer);
  assert.ok(noSecretLeft(r.text), r.text);
  assert.ok(r.count >= 3);
});

test("stack traces: connection URLs in error messages are hidden, home-folder paths become ~", () => {
  const home = os.homedir();
  const err = new Error(`connect ECONNREFUSED postgres://shop:${F.password}@localhost:5432/shop`);
  err.stack = `${err.message}\n    at Client.connect (${home}\\Documents\\shop\\db.js:12:9)\n    at ${home.replace(/\\/g, "/")}/Documents/shop/server.js:4:1`;
  const r = redactHomePath(redactSecrets(err.stack).text);
  assert.ok(!r.includes(F.password));
  assert.ok(!r.toLowerCase().includes(home.toLowerCase()) && !r.toLowerCase().includes(home.replace(/\\/g, "/").toLowerCase()), r);
  assert.match(r, /~\\Documents\\shop\\db\.js:12:9/);
});

test("provider errors: a Groq 401 that echoes the key, an Authorization header in a request dump", () => {
  const groqError = `{"error":{"message":"Invalid API Key: ${F.groq}","type":"invalid_request_error"}}`;
  assert.ok(!redactSecrets(groqError).text.includes(F.groq));
  const dump = `POST /v1/chat/completions\nAuthorization: Bearer ${F.openai}\nContent-Type: application/json`;
  const r = redactSecrets(dump).text;
  assert.ok(!r.includes(F.openai) && r.includes("Content-Type: application/json"));
  const masked = "Incorrect API key provided: sk-proj-****abcd. You can find your API key at platform.example.com.";
  assert.equal(redactSecrets(masked).text, masked, "an already-masked key isn't mangled");
});

test(".env content pasted into a question, secrets in comments, AWS secret assignments", () => {
  const pasted = `GROQ_API_KEY=${F.groq}\nDATABASE_PASSWORD=${F.password}\nPORT=3000\n// old key: ${F.github}\naws_secret_access_key = ${F.awsSecret}`;
  const r = redactSecrets(pasted).text;
  assert.ok(noSecretLeft(r), r);
  assert.match(r, /PORT=3000/, "normal settings stay");
});

test("false-positive guards: code that NAMES a password, hashes, and documented placeholders stay untouched", () => {
  const safe = [
    "const password = req.body.password;",
    "if (!token) return res.status(401).end();",
    "const sha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';",
    "GROQ_API_KEY=your-key-here",
    "KIRITAN_DATABASE_URL=postgres://kiritan_checker:YOUR-PASSWORD@localhost:5432/kiritan_sandbox",
    "KIRITAN_DATABASE_URL=postgres://kiritan_checker:pick-a-password@localhost:5432/kiritan_sandbox",
    "one line, `GROQ_API_KEY=gsk_...`, no quotes",
  ];
  for (const line of safe) assert.deepEqual(scanSecrets(line), [], `flagged: ${line}`);
  assert.equal(isPlaceholderValue("your-new-password"), true);
});

test("regression (first-commit dry run, 2026-11-28): the 6 false alarms found in Kiritan's own code stay fixed", () => {
  const formerFalseAlarms = [
    'plan: `so Git never commits ${add.includes(".env") ? "your secrets" : "them"}.`',
    'call(bridge, { method: "GET", route: "/events?after=0", token: "wrong" })',
    '"x-ratelimit-reset-tokens": "7.66s",',
    "const url = `postgres://u:${process.env.DB_PASS}@localhost/shop`;",
    "`https://user:${pw}%40home@api.example.com/x`",
    "`postgresql://me:pa:${pw}@[::1]:5432/db`",
  ];
  for (const line of formerFalseAlarms) assert.deepEqual(scanSecrets(line), [], `still flagged: ${line}`);
  // ...while real hard-coded secrets right next to them are still caught:
  assert.equal(scanSecrets(`token: "${["live", "tok", "9f2k"].join("_")}"`).length, 1);
  assert.equal(scanSecrets(`const url = "postgres://u:${F.password}@localhost/shop";`).length, 1);
});

test("placeholders for AI requests: one-way, consistent within one request, independent between requests", () => {
  const text = `const a = "${F.groq}";\nconst b = "${F.groq}";\nconst c = "${F.github}";`;
  const state = new Map();
  const out = placeholderSecrets(text, state).text;
  assert.equal(out, 'const a = "⟦REDACTED:groq-key#1⟧";\nconst b = "⟦REDACTED:groq-key#1⟧";\nconst c = "⟦REDACTED:github-token#2⟧";');
  assert.equal(containsPlaceholder(out), true);
  assert.equal(containsPlaceholder("const a = process.env.GROQ_API_KEY;"), false);
  const second = placeholderSecrets(`x = "${F.github}"`, new Map()).text;
  assert.equal(second, 'x = "⟦REDACTED:github-token#1⟧"', "a new request starts numbering again (no shared memory)");
});

test("known exact secrets (from mentor/.env) are hidden even in a format no pattern knows", () => {
  const odd = ["pw", rnd(10), "end"].join("-");
  assert.deepEqual(scanSecrets(`value is ${odd}`), []);
  registerKnownSecrets([odd, "short", "your-key-here"]);
  try {
    assert.equal(redactSecrets(`value is ${odd}`).text, "value is [secret hidden: known secret from mentor/.env]");
    assert.deepEqual(scanSecrets("short"), [], "values under 6 characters are ignored");
  } finally {
    clearKnownSecrets();
  }
});

test("secret file names (.env, keys) are recognized; .env.example is not", () => {
  for (const f of [".env", "mentor/.env", ".env.local", "server.pem", "id_rsa", "C:\\x\\credentials.json", "app.key"]) assert.equal(isSecretFileName(f), true, f);
  for (const f of [".env.example", "mentor/.env.example", "keys.js", "env.js", "README.md"]) assert.equal(isSecretFileName(f), false, f);
});

// ---------- M0 Step 2 ----------

test("regression (Step 2): an environment variable NAME is not a secret, but lower-case snake_case values still are", () => {
  // privacy.js flagged its own name table ("bearer-token": "API_TOKEN") when the hook test copied it.
  for (const line of ['"bearer-token": "API_TOKEN",', '{ keyEnv: "OPENAI_API_KEY" }', 'const password = "DATABASE_PASSWORD";', "SECRET_NAME=GROQ_API_KEY"]) {
    assert.deepEqual(scanSecrets(line), [], `flagged: ${line}`);
  }
  assert.equal(scanSecrets(`token: "${["live", "tok", "9f2k"].join("_")}"`).length, 1, "the ALL_CAPS rule is case-sensitive");
});

test("AI requests: placeholders are consistent across ALL messages of one request, and the prompt rule is added", () => {
  const messages = [
    { role: "system", content: "You are a mentor." },
    { role: "user", content: `My key is ${F.groq}` },
    { role: "assistant", content: "ok" },
    { role: "user", content: `Again: ${F.groq} and ${F.github}`, images: ["(base64 stays untouched)"] },
  ];
  const { messages: out, hidden } = protectMessages(messages);
  assert.equal(hidden, 2);
  assert.ok(noSecretLeft(JSON.stringify(out)), JSON.stringify(out));
  assert.equal(out[1].content, "My key is ⟦REDACTED:groq-key#1⟧");
  assert.equal(out[3].content, "Again: ⟦REDACTED:groq-key#1⟧ and ⟦REDACTED:github-token#2⟧");
  assert.deepEqual(out[3].images, ["(base64 stays untouched)"]);
  assert.ok(out[0].content.endsWith(PLACEHOLDER_RULE), "the rule goes into the system message");
  assert.equal(messages[1].content, `My key is ${F.groq}`, "the caller's messages are not changed in place");
  const clean = protectMessages([{ role: "system", content: "You are a mentor." }, { role: "user", content: "what is a loop?" }]);
  assert.equal(clean.hidden, 0);
  assert.equal(clean.messages[0].content, "You are a mentor.", "no rule when nothing was hidden");
  assert.equal(protectMessages([{ role: "user", content: F.openai }]).messages[0].content, PLACEHOLDER_RULE, "no system message → one is added");
});

test("regression (Step 2 flow test): a secret found ANYWHERE in a request is hidden EVERYWHERE in it", () => {
  const msgs = [{ role: "system", content: "s" }, { role: "user", content: `const dbPassword = "${F.password}";` }, { role: "user", content: `why is ${F.password} wrong?` }];
  const out = protectMessages(msgs).messages;
  assert.ok(!JSON.stringify(out).includes(F.password));
  assert.equal(out[2].content, "why is ⟦REDACTED:secret-assignment#1⟧ wrong?", "same secret, same placeholder, even in a plain sentence");
  // Short values are hidden only where a pattern found them, so a 1-letter password can't wipe out every "p".
  // (The URL is built at runtime: the commit coach flagged the literal version of this line. Test hygiene.)
  const tiny = ["postgres://u", "p@h/db is a plain path"].join(":");
  assert.equal(protectMessages([{ role: "user", content: tiny }]).messages[1].content, "postgres://u:⟦REDACTED:url-password#1⟧@h/db is a plain path");
});

test("precision (Step 2 self-review): names in code aren't secrets, and generic letters-only values are hidden only where found", () => {
  // A localStorage key or a header NAME (camelCase / kebab-case words) is not a secret...
  for (const line of ['const TOKEN_KEY = "authToken";', 'const tokenHeader = "x-auth-token";']) assert.deepEqual(scanSecrets(line), [], `flagged: ${line}`);
  // ...but real-looking secrets next to them still are. (Inputs built at runtime: test hygiene.)
  const q = (value) => `"${value}"`;
  assert.equal(scanSecrets(`app.use(session({ secret: ${q(["keyboard", "cat"].join(" "))} }));`).length, 1);
  assert.equal(scanSecrets(`const password = ${q(["my", "secret"].join(""))};`).length, 1);
  // The name filters are only for the generic rules: a camelCase URL password IS a password.
  assert.equal(scanSecrets(["postgres://shop", "mySecretPass@localhost/shop"].join(":")).length, 1);
  assert.deepEqual(knownSecretsFromEnv(["DB_PASSWORD", "my-secret-pass"].join("=")), ["my-secret-pass"], "values from .env are trusted as secrets");
  // A letters-only value from the GENERIC rule is replaced where it was found, not everywhere: otherwise every
  // "keyboard" in the prompt would become a placeholder, the AI would copy them, and every proposal would be blocked.
  const out = protectMessages([{ role: "user", content: `const sessionSecret = ${q("keyboard")};` }, { role: "user", content: "my keyboard is broken" }]).messages;
  assert.equal(out[1].content, 'const sessionSecret = "⟦REDACTED:secret-assignment#1⟧";');
  assert.equal(out[2].content, "my keyboard is broken");
});

test("KNOWN LIMITATION (documented, not fixed): a password that appears ONLY in a plain sentence isn't recognized", () => {
  // No pattern can tell "my password is <a real password>" from normal words. Kiritan catches it only if the same value
  // is also in your code (see above) or in mentor/.env. The real defense: keep secrets in .env, never type them into chats.
  assert.deepEqual(scanSecrets(`my password is ${F.password}`), []);
});

test("known secrets from mentor/.env: key-like names and URL passwords only; registering is counted per owner", () => {
  const odd = ["pw", rnd(10), "end"].join("-");
  const env = [`GROQ_API_KEY=${F.groq}`, `KIRITAN_DATABASE_URL=postgres://kiritan_checker:${F.password}@localhost:5432/kiritan_sandbox`,
    `MY_SERVICE_TOKEN=${odd}`, "PORT=3000", "OLLAMA_URL=http://localhost:11434", "OPENAI_API_KEY=your-key-here", "# a comment"].join("\n");
  assert.deepEqual(knownSecretsFromEnv(env).sort(), [F.groq, F.password, odd].sort());
  assert.deepEqual(knownSecretsFromEnv("not = an env file ="), []);
  registerKnownSecrets([odd]);
  registerKnownSecrets([odd]); // a second Mentor in the same process
  try {
    forgetKnownSecrets([odd]);
    assert.match(redactSecrets(`v=${odd}`).text, /known secret/, "still registered by the other owner");
    forgetKnownSecrets([odd]);
    assert.equal(redactSecrets(`v=${odd}`).text, `v=${odd}`, "gone once both owners forgot it");
  } finally {
    clearKnownSecrets();
  }
});

test("Move it to .env: placeholders become process.env.NAME, and .env.example gets fake values only", () => {
  const ph = (rule, n) => `⟦REDACTED:${rule}#${n}⟧`;
  const code = [
    `const key = "${ph("groq-key", 1)}";`,
    `const again = '${ph("groq-key", 1)}';`,
    `const pool = new Pool({ connectionString: "postgres://shop:${ph("url-password", 2)}@localhost:5432/shop" });`,
    `const headers = { Authorization: "Bearer ${ph("bearer-token", 3)}" };`,
    `const dbPassword = "${ph("secret-assignment", 4)}";`,
    `const url = \`redis://u:${ph("url-password", 5)}@\${host}:6379\`;`,
    `// old key: ${ph("github-token", 6)}`,
    "",
  ].join("\n");
  const doc = `GROQ_API_KEY=${ph("groq-key", 1)}\n`;
  const { files, vars } = moveSecretsToEnv([{ path: "C:/p/server.js", after: code }, { path: "C:/p/README.md", after: doc }, { path: "C:/p/x.js", after: "const a = 1;\n" }]);
  assert.deepEqual(files[0].after.split("\n"), [
    "const key = process.env.GROQ_API_KEY;",
    "const again = process.env.GROQ_API_KEY;",
    "const pool = new Pool({ connectionString: process.env.DATABASE_URL });",
    "const headers = { Authorization: `Bearer ${process.env.API_TOKEN}` };",
    "const dbPassword = process.env.DB_PASSWORD;",
    "const url = `redis://u:${process.env.DATABASE_PASSWORD}@${host}:6379`;",
    "// old key: your-token-here",
    "",
  ]);
  assert.equal(files[1].after, "GROQ_API_KEY=your-key-here\n", "outside code: an obvious example value");
  assert.equal(files[2].changed, false);
  assert.deepEqual(vars, [
    { name: "GROQ_API_KEY", example: "your-key-here" },
    { name: "DATABASE_URL", example: "postgres://shop:YOUR-PASSWORD@localhost:5432/shop" },
    { name: "API_TOKEN", example: "your-token-here" },
    { name: "DB_PASSWORD", example: "your-password-here" },
    { name: "DATABASE_PASSWORD", example: "your-password-here" },
  ]);
  for (const f of files) assert.equal(containsPlaceholder(f.after), false, f.path);
  const envExample = vars.map((v) => `${v.name}=${v.example}`).join("\n");
  assert.deepEqual(scanSecrets(envExample), [], "the .env.example lines pass the commit scanner");
  assert.deepEqual(scanSecrets(files[0].after), []);
  assert.equal(toEnvName("dbPassword"), "DB_PASSWORD");
  assert.equal(toEnvName("api-key"), "API_KEY");
  assert.equal(withArticle("AWS access key"), "an AWS access key");
});

test("saving to disk: scrubText hides secrets and the home folder; homePath:false keeps paths exact (teaching.json)", () => {
  const home = os.homedir();
  const text = `${home}\\Documents\\shop\\db.js failed with postgres://shop:${F.password}@localhost/shop`;
  assert.equal(scrubText(text), "~\\Documents\\shop\\db.js failed with postgres://shop:[secret hidden: password in a connection URL]@localhost/shop");
  const saved = scrubDeep({ file: `${home}\\Documents\\x.js`, hints: [`token = "${F.github}"`], level: 2, nothing: null }, { homePath: false });
  assert.equal(saved.file, `${home}\\Documents\\x.js`, "the path stays exact");
  assert.ok(!saved.hints[0].includes(F.github));
  assert.equal(saved.level, 2);
  assert.equal(saved.nothing, null);
});

// ---------- M1 Step 4 (decision B): secrets written as plain words, in EVERY request and in saved text ----------

const CTX = { level: "beginner", stage: 1, senior: false, characterName: "Kiritan", voiceLanguage: "english" };
// Lines that LOOK like "secret word + value" but are code, not secrets.
const TRICKY_CODE = [
  "const token = req.headers.authorization;",
  "const cache = { key: 'products-list-v2', ttl: 60 };",
  "const pin = getPin(user);",
  "user.password = hashed_value_2;",
  "const apiKey = process.env.GROQ_API_KEY;",
  "// the token is refreshed every 15min",
  "console.log('Error: token expired_123');",
].join("\n");

test("plain words: a password typed in a NORMAL question is a placeholder for the AI, hidden in the job's title, and hidden on disk", () => {
  const question = "my password is Bear2027z, why can't I log in?";
  const out = protectMessages(prompts.askMessages({ question, fileLabel: "src/login.js", numberedCode: "1 | login(user);", ctx: CTX }));
  const sent = JSON.stringify(out.messages);
  assert.ok(!sent.includes("Bear2027z"), "the local model never receives it (before Step 4 it did)");
  assert.match(sent, /⟦REDACTED:prose-secret#1⟧/);
  assert.equal(out.hidden, 1);
  assert.equal(out.mask(`You asked: ${question}`), "You asked: my password is ⟦REDACTED:prose-secret#1⟧, why can't I log in?", "the job's title (log entry) too");
  assert.equal(scrubText(`You asked: ${question}`), "You asked: my password is [secret hidden: secret written in words], why can't I log in?", "and anything else written to disk");
  assert.deepEqual(proseSecretValues("the api key: abc123xyz789 and token t0k3n-value!"), ["abc123xyz789", "t0k3n-value"]);
});

test("plain words: the same value inside the attached code is hidden too (one placeholder everywhere in the request)", () => {
  const out = protectMessages(prompts.askMessages({ question: "my password is Bear2027z, is that ok?", fileLabel: "db.js", numberedCode: '1 | const pw = "Bear2027z";', ctx: CTX }));
  const sent = JSON.stringify(out.messages);
  assert.ok(!sent.includes("Bear2027z"));
  assert.equal(sent.match(/⟦REDACTED:[a-z-]+#1⟧/g).length >= 2, true, "both places, one placeholder");
});

test("plain words leave CODE alone in every kind of Kiritan prompt (attachments and code blocks aren't prose)", () => {
  const numbered = TRICKY_CODE.split("\n").map((l, i) => `${i + 1} | ${l}`).join("\n");
  const cases = {
    review: prompts.reviewMessages({ fileLabel: "src/a.js", codeLanguage: "JavaScript", numberedCode: numbered, lessonText: "", evidenceText: "Syntax OK", ctx: CTX }),
    ask: prompts.askMessages({ question: "why is this slow?", fileLabel: "src/a.js", numberedCode: numbered, evidenceText: "Syntax OK", selection: { text: TRICKY_CODE, startLine: 1, endLine: 7 }, ctx: CTX }),
    explain: prompts.explainCodeMessages({ name: "token", numberedCode: numbered, fileLabel: "src/a.js", ctx: CTX }),
    terminal: prompts.terminalExplainMessages({ commandLine: "node a.js", exitCode: 1, output: TRICKY_CODE, errorText: "Error: token expired_123", fileLabel: "src/a.js", numberedCode: numbered, ctx: CTX }),
    code: prompts.codeTaskMessages({ kind: "fix", fileLabel: "src/a.js", code: TRICKY_CODE, problems: "line 1: something", ctx: CTX }),
    commit: prompts.commitMessageMessages({ branch: "main", stat: " src/a.js | 7 +++", diff: TRICKY_CODE.split("\n").map((l) => `+${l}`).join("\n"), recent: ["feat: x"], ctx: CTX }),
    guided: prompts.guidedSessionMessages({ goal: "make it faster", fileLabel: "src/a.js", numberedCode: numbered, ctx: CTX }),
    plan: prompts.projectPlanMessages({ goal: "a shop API", ctx: CTX }),
    general: prompts.generalQuestionMessages({ question: "what is a loop?", ctx: CTX }),
  };
  for (const [name, messages] of Object.entries(cases)) {
    const out = protectMessages(messages);
    assert.equal(out.hidden, 0, `${name}: nothing hidden`);
    assert.deepEqual(out.messages, messages, `${name}: the request is unchanged`);
  }
  // The control: the same lines written as PLAIN PROSE are caught (so the check above isn't passing by accident).
  assert.deepEqual(proseSecretValues(TRICKY_CODE.replace(/\n/g, " ")), ["products-list-v2", "hashed_value_2", "expired_123"]);
});

test("plain words: code expressions and placeholders aren't secrets; the commit scanner and redactSecrets are unchanged", () => {
  assert.deepEqual(proseSecretValues("my token is req.headers.authorization and the key is process.env.API_KEY"), []);
  assert.deepEqual(proseSecretValues("the token is getToken(user) and the password is your-password-here"), []);
  assert.deepEqual(proseSecretValues("How do I store a password safely? What is an API key? Use a password manager."), []);
  assert.deepEqual(scanSecrets("my password is Bear2027z"), [], "the commit scanner doesn't use the plain-words check (docs and tests contain such examples)");
  assert.equal(redactSecrets("my password is Bear2027z").count, 0, "nor does redactSecrets (provider error text, Git diffs)");
});
