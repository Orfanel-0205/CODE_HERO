// Phase 4.6: the PostgreSQL checker. A fake client proves the safety rules (always ROLLBACK, BEGIN/COMMIT
// stripped, password never shown). If MENTOR_TEST_DATABASE_URL is set, one test also uses the REAL server.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createSqlChecker, readDatabaseUrl, stripTransactionControl, lineAt, friendlyDbError, usesExamplePassword } from "../db.js";

// A fake connection URL, built at runtime so this file never contains a credential-shaped literal (M0 test hygiene).
const URL = ["postgres://kiritan_checker", ":", "s3cret-PASS", "@localhost:5432/kiritan_sandbox"].join("");

// Records every query; fails queries that contain "BROKEN" like PostgreSQL would (with a position).
function fakeClientClass(log, { failConnect = null } = {}) {
  return class FakeClient {
    constructor(options) { log.push({ options }); }
    async connect() { if (failConnect) throw new Error(failConnect); }
    async query(text) {
      log.push(text);
      const at = text.indexOf("BROKEN");
      if (at !== -1) {
        const err = new Error('syntax error at or near "BROKEN"');
        err.position = String(at + 1);
        err.code = "42601";
        throw err;
      }
      return { rows: [{ db: "kiritan_sandbox", who: "kiritan_checker", version: "PostgreSQL 18.1 on x86_64" }] };
    }
    async end() { log.push("END"); }
  };
}

test("checks run inside ONE transaction that is ALWAYS rolled back, earlier migrations first", async () => {
  const log = [];
  const checker = createSqlChecker({ url: URL, ClientImpl: fakeClientClass(log) });
  const ok = await checker.check([{ name: "001.sql", sql: "CREATE TABLE products (id serial primary key);" }, { name: "002.sql", sql: "ALTER TABLE products ADD price numeric;" }]);
  assert.deepEqual(ok, { ok: true, connected: true, stripped: false });
  const queries = log.filter((e) => typeof e === "string");
  assert.deepEqual(queries, ["BEGIN", "CREATE TABLE products (id serial primary key);", "ALTER TABLE products ADD price numeric;", "ROLLBACK", "END"]);
  assert.equal(log[0].options.application_name, "kiritan-check");
  assert.equal(log[0].options.statement_timeout, 5000, "every check has a time limit");
});

test("an error says which file and which LINE, and the transaction is still rolled back", async () => {
  const log = [];
  const checker = createSqlChecker({ url: URL, ClientImpl: fakeClientClass(log) });
  const result = await checker.check([{ name: "001.sql", sql: "CREATE TABLE a (id int);" }, { name: "002.sql", sql: "CREATE TABLE b (\n  id int,\n  BROKEN\n);" }]);
  assert.equal(result.ok, false);
  assert.equal(result.failedFile, "002.sql");
  assert.equal(result.line, 3);
  assert.match(result.error, /syntax error at or near "BROKEN"/);
  assert.deepEqual(log.filter((e) => typeof e === "string").slice(-2), ["ROLLBACK", "END"]);
});

test("BEGIN / COMMIT inside a migration are removed, so it can never commit itself", async () => {
  const sql = "BEGIN;\nCREATE TABLE t (id int);\nCOMMIT;\n";
  assert.deepEqual(stripTransactionControl(sql), { text: "\nCREATE TABLE t (id int);\n\n", removed: true });
  const plpgsql = "CREATE FUNCTION f() RETURNS void AS $$\nBEGIN\n  RETURN;\nEND;\n$$ LANGUAGE plpgsql;";
  assert.equal(stripTransactionControl(plpgsql).removed, false, "PL/pgSQL BEGIN ... END; blocks are left alone");
  const numbered = stripTransactionControl("BEGIN;\nCREATE TABLE t (\n  BROKEN\n);\nCOMMIT;");
  assert.equal(lineAt(numbered.text, numbered.text.indexOf("BROKEN") + 1), 3, "line numbers still match the original file");
  const log = [];
  const result = await createSqlChecker({ url: URL, ClientImpl: fakeClientClass(log) }).check([{ name: "001.sql", sql }]);
  assert.equal(result.stripped, true);
  assert.ok(!log.some((e) => typeof e === "string" && /^\s*COMMIT/m.test(e)));
});

test("the password is never shown, even when the error contains it", async () => {
  const log = [];
  const checker = createSqlChecker({ url: URL, ClientImpl: fakeClientClass(log, { failConnect: "could not connect with s3cret-PASS" }) });
  const result = await checker.check([{ name: "a.sql", sql: "SELECT 1" }]);
  assert.equal(result.connected, false);
  assert.ok(!result.error.includes("s3cret-PASS"));
  assert.match(result.error, /\[password hidden\]/);
  const ping = await checker.ping();
  assert.ok(!JSON.stringify(ping).includes("s3cret-PASS"));
});

test("the address is read from mentor/.env; the example placeholder doesn't count", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiritan-db-env-"));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, "KIRITAN_DATABASE_URL=postgres://kiritan_checker:YOUR-PASSWORD@localhost:5432/kiritan_sandbox\n");
  assert.equal(readDatabaseUrl(file), null);
  fs.writeFileSync(file, `GROQ_API_KEY=x\nKIRITAN_DATABASE_URL=${URL}\n`);
  assert.equal(readDatabaseUrl(file), URL);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("security: a password printed in the README (a 'default credential') is recognized, so Kiritan can warn", () => {
  assert.equal(usesExamplePassword("postgres://kiritan_checker:pick-a-password@localhost:5432/kiritan_sandbox"), true);
  assert.equal(usesExamplePassword(["postgres://kiritan_checker", "postgres@localhost:5432/kiritan_sandbox"].join(":")), true);
  assert.equal(usesExamplePassword(URL), false, "a real, chosen password is fine");
  assert.equal(usesExamplePassword("not a url"), false);
});

test("helpers: character position → line, and connection errors → a next step", () => {
  assert.equal(lineAt("a\nb\nc BROKEN", 9), 3);
  assert.equal(lineAt("x", undefined), null);
  assert.match(friendlyDbError('password authentication failed for user "kiritan_checker"'), /password .* doesn't match/);
  assert.match(friendlyDbError('database "kiritan_sandbox" does not exist'), /Run the setup SQL in pgAdmin/);
  assert.match(friendlyDbError("connect ECONNREFUSED 127.0.0.1:5432"), /isn't answering/);
});

test("REAL PostgreSQL (only when MENTOR_TEST_DATABASE_URL is set): good SQL passes, bad SQL fails, nothing is left behind", async (t) => {
  const url = process.env.MENTOR_TEST_DATABASE_URL;
  if (!url) return t.skip("set MENTOR_TEST_DATABASE_URL to test against your real kiritan_sandbox");
  const checker = createSqlChecker({ url });
  assert.equal((await checker.ping()).ok, true);
  const table = `kiritan_test_${Date.now()}`;
  assert.equal((await checker.check([{ name: "001.sql", sql: `CREATE TABLE ${table} (id serial PRIMARY KEY, name text NOT NULL);\nINSERT INTO ${table} (name) VALUES ('Apple');` }])).ok, true);
  const bad = await checker.check([{ name: "002.sql", sql: `CREATE TABLE ${table}_b (\n  id serial PRIMARY KEY,\n  price numbr\n);` }]);
  assert.equal(bad.ok, false);
  assert.equal(bad.line, 3);
  const leftover = await checker.check([{ name: "check.sql", sql: `SELECT 1 FROM ${table}` }]);
  assert.equal(leftover.ok, false, "the table from the first check was rolled back");
  assert.match(leftover.error, /does not exist/);
});
