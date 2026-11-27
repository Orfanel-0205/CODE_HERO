// M0: finding and hiding secrets. Every fake secret is BUILT AT RUNTIME, so this file never contains
// key-shaped text (scanners and GitHub would flag it, and it would teach the wrong habit).

import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";

import {
  scanSecrets, redactSecrets, placeholderSecrets, containsPlaceholder, registerKnownSecrets, clearKnownSecrets,
  isSecretFileName, redactHomePath, isPlaceholderValue,
} from "../privacy.js";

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
