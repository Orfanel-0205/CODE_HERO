// PostgreSQL checks (Phase 4.6): Kiritan proves SQL works BEFORE you see it.
//
// How it stays safe:
//   - It only connects to a separate test database (kiritan_sandbox) as a limited user (kiritan_checker),
//     never to your project's database and never as the postgres superuser.
//   - Every check runs inside a TRANSACTION that is always ROLLED BACK. PostgreSQL can even undo
//     CREATE TABLE, so nothing is ever left behind. BEGIN/COMMIT lines in the SQL are removed first,
//     so a migration can't commit itself.
//   - Each check has a time limit, and the password is never shown or logged.
// Setup (once, in pgAdmin): see README → "PostgreSQL". The address goes in mentor/.env as
//   KIRITAN_DATABASE_URL=postgres://kiritan_checker:YOUR-PASSWORD@localhost:5432/kiritan_sandbox

import fs from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";

/** Reads KIRITAN_DATABASE_URL from a .env file. Null when missing or still the example placeholder. */
export function readDatabaseUrl(file) {
  if (!file) return null;
  try {
    const url = parseEnv(fs.readFileSync(file, "utf8")).KIRITAN_DATABASE_URL?.trim();
    return url && /^postgres(ql)?:\/\//.test(url) && !/YOUR-PASSWORD/i.test(url) ? url : null;
  } catch {
    return null;
  }
}

/** True when the password is one printed in the README or .env.example (anyone could know it). */
export function usesExamplePassword(url) {
  try {
    return /^(pick-a-password|your-password|password|postgres|kiritan|kiritan_checker)$/i.test(decodeURIComponent(new URL(url).password));
  } catch {
    return false;
  }
}

/** Transaction control inside the SQL would break the "always rolled back" promise, so it's removed. */
export function stripTransactionControl(sql) {
  let removed = false;
  // [ \t] (not \s) so line breaks stay: error line numbers must still match YOUR file.
  const text = String(sql).replace(/^[ \t]*(BEGIN|COMMIT|ROLLBACK|START[ \t]+TRANSACTION|END[ \t]+TRANSACTION)[ \t]*;[ \t]*$/gim, () => {
    removed = true;
    return "";
  });
  return { text, removed };
}

/** PostgreSQL reports where an error is as a character position; people need a line number. */
export function lineAt(text, position) {
  if (!position) return null;
  return String(text).slice(0, Number(position) - 1).split("\n").length;
}

/**
 * A checker for one sandbox database. check(files) runs [{ name, sql }] in order inside ONE transaction
 * (earlier migrations first, so later ones can use their tables), then rolls everything back.
 * Returns { ok, connected, failedFile, line, error }.
 */
export function createSqlChecker({ url, ClientImpl = pg.Client, timeoutMs = 5000 } = {}) {
  if (!url) throw new Error("No database address");
  let password = "";
  try { password = decodeURIComponent(new URL(url).password); } catch { /* no password in the address */ }
  const hide = (text) => (password ? String(text ?? "").split(password).join("[password hidden]") : String(text ?? ""));
  const newClient = () => new ClientImpl({ connectionString: url, connectionTimeoutMillis: 4000, statement_timeout: timeoutMs, query_timeout: timeoutMs + 1000, application_name: "kiritan-check" });

  return {
    /** Can Kiritan reach the sandbox? Returns { ok, version } or { ok: false, error }. */
    async ping() {
      const client = newClient();
      try {
        await client.connect();
        const result = await client.query("SELECT current_database() AS db, current_user AS who, version() AS version");
        const row = result.rows[0];
        return { ok: true, database: row.db, user: row.who, version: String(row.version).match(/PostgreSQL [\d.]+/)?.[0] ?? row.version };
      } catch (err) {
        return { ok: false, error: friendlyDbError(hide(err.message)) };
      } finally {
        await client.end().catch(() => {});
      }
    },

    async check(files) {
      const client = newClient();
      try {
        await client.connect();
      } catch (err) {
        return { ok: false, connected: false, error: friendlyDbError(hide(err.message)) };
      }
      let current = null;
      try {
        await client.query("BEGIN");
        for (const file of files) {
          current = file;
          const { text, removed } = stripTransactionControl(file.sql);
          file.strippedTransaction = removed;
          if (text.trim()) await client.query(text);
        }
        return { ok: true, connected: true, stripped: files.some((f) => f.strippedTransaction) };
      } catch (err) {
        const text = current ? stripTransactionControl(current.sql).text : "";
        return { ok: false, connected: true, failedFile: current?.name ?? null, line: lineAt(text, err.position), code: err.code ?? null, error: hide(err.message) };
      } finally {
        await client.query("ROLLBACK").catch(() => {}); // ALWAYS: nothing stays in the database
        await client.end().catch(() => {});
      }
    },
  };
}

/** Turns PostgreSQL's connection errors into a next step. */
export function friendlyDbError(message) {
  if (/password authentication failed/i.test(message)) return "The password for kiritan_checker in mentor/.env doesn't match. Check KIRITAN_DATABASE_URL.";
  if (/database "?kiritan_sandbox"? does not exist/i.test(message)) return "The kiritan_sandbox database doesn't exist yet. Run the setup SQL in pgAdmin (README → PostgreSQL).";
  if (/role "?kiritan_checker"? does not exist/i.test(message)) return "The kiritan_checker user doesn't exist yet. Run the setup SQL in pgAdmin (README → PostgreSQL).";
  if (/ECONNREFUSED|connect ETIMEDOUT|timeout/i.test(message)) return "PostgreSQL isn't answering on localhost:5432. Is the postgresql-x64-18 service running?";
  return message;
}
