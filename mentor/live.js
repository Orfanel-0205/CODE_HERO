// Live comments (Phase 4.6): Kiritan names what you just wrote, in real technical terms, as you type.
//
// It's plain code (the acorn parser), not AI, so it's instant, free, works offline, and never names
// something that isn't really in your code. Each name comes with a one-line meaning from TERMS.
//   "Express route handler: POST /api/products"   "object destructuring { name, price }"
//   "⚠ SQL built from strings: SQL injection risk"
// Half-typed code that doesn't parse yet is skipped (no comments on code you're in the middle of writing).

import path from "node:path";

import { parseJs } from "./analysis.js";
import { scanSecrets } from "./privacy.js";

/** Every name Kiritan uses, with a plain-English meaning (hand-written, checked by tests). */
export const TERMS = {
  "function-declaration": { name: "function declaration", plain: "A named, reusable block of code. It takes inputs (parameters) and can give back a value (return)." },
  "arrow-function": { name: "arrow function", plain: "A short way to write a function: (inputs) => result. Common for small functions and callbacks." },
  "function-expression": { name: "function expression", plain: "A function stored in a variable or passed somewhere, instead of declared with a name on its own line." },
  "default-parameter": { name: "default parameter", plain: "A value a parameter gets automatically when the caller doesn't pass one." },
  "rest-parameter": { name: "rest parameter", plain: "...name collects all remaining arguments into an array." },
  "async-function": { name: "async function", plain: "A function that can wait for slow work (database, network) with await, without freezing the program. It always returns a Promise." },
  "await": { name: "await", plain: "Pauses this async function until the Promise finishes, then gives you its result." },
  "variable-const": { name: "constant (const)", plain: "A name for a value that won't be reassigned." },
  "variable-let": { name: "variable (let)", plain: "A name for a value that can change later." },
  "destructuring-object": { name: "object destructuring", plain: "Takes properties out of an object into variables in one line: const { a, b } = obj." },
  "destructuring-array": { name: "array destructuring", plain: "Takes items out of an array by position into variables: const [first, second] = list." },
  "template-literal": { name: "template literal", plain: "A string in backticks where ${...} inserts values." },
  "spread": { name: "spread syntax", plain: "...value copies the items of an array or the properties of an object into a new one." },
  "if-statement": { name: "if statement (condition)", plain: "Runs code only when a condition is true." },
  "ternary": { name: "ternary operator", plain: "condition ? valueIfTrue : valueIfFalse, a one-line if/else that gives back a value." },
  "switch": { name: "switch statement", plain: "Picks one of several branches by comparing a value against cases." },
  "for-loop": { name: "for loop", plain: "Repeats code with a counter: start; condition; step." },
  "for-of": { name: "for...of loop", plain: "Repeats code once for each item of an array (or other list)." },
  "for-in": { name: "for...in loop", plain: "Repeats code once for each property name of an object." },
  "while-loop": { name: "while loop", plain: "Repeats code as long as a condition stays true." },
  "array-method": { name: "array method", plain: "A built-in function on arrays. map makes a new array, filter keeps some items, reduce combines them into one value." },
  "try-catch": { name: "try/catch (error handling)", plain: "Runs risky code in try. If it throws an error, catch handles it instead of crashing the program." },
  "throw": { name: "throw", plain: "Stops the current code and reports an error to the nearest catch." },
  "class": { name: "class", plain: "A blueprint for objects that share the same properties and methods." },
  "inheritance": { name: "inheritance (extends)", plain: "A class that gets everything from another class and adds or changes some of it." },
  "require": { name: "module import (require)", plain: "Loads code from another file or package (CommonJS style)." },
  "import": { name: "module import (import)", plain: "Loads code from another file or package (ES module style)." },
  "export": { name: "export", plain: "Makes something from this file available to other files." },
  "promise": { name: "Promise", plain: "An object for a result that arrives later (or fails). await or .then() gets the result." },
  "promise-then": { name: "promise chain (.then)", plain: "Runs a function when a Promise finishes. The older style of await." },
  "callback": { name: "callback", plain: "A function you pass to another function, so it can call it later." },
  "express-app": { name: "Express app", plain: "The web server object from the Express framework. Routes and middleware are added to it." },
  "router": { name: "Express router", plain: "A mini app that groups related routes, then gets mounted on the main app with app.use()." },
  "route-handler": { name: "Express route handler", plain: "Code that runs when a request with this HTTP method and path arrives, and sends back a response." },
  "middleware": { name: "middleware", plain: "A function that runs on requests before the routes, for things like parsing JSON, logging or checking logins." },
  "listen": { name: "server start (listen)", plain: "Starts the server, so it waits for requests on a port." },
  "json-response": { name: "JSON response", plain: "Sends data back to the client as JSON, the standard format for APIs." },
  "status-code": { name: "HTTP status code", plain: "A number that tells the client what happened: 2xx success, 4xx the client's mistake, 5xx the server's mistake." },
  "request-body": { name: "request body (req.body)", plain: "The data the client sent, like a JSON form. Never trust it: check it first." },
  "request-params": { name: "route parameters (req.params)", plain: "Values from the URL path, like the 42 in /products/42." },
  "request-query": { name: "query string (req.query)", plain: "Values after ? in the URL, like ?page=2." },
  "env-var": { name: "environment variable", plain: "A setting from outside the code (like .env), used for secrets and config so they never sit in your code." },
  "pg-pool": { name: "database connection pool", plain: "A set of reusable connections to PostgreSQL, so each request doesn't open a new one." },
  "sql-query": { name: "SQL query", plain: "A command for the database: read (SELECT), add (INSERT), change (UPDATE) or remove (DELETE) rows." },
  "sql-parameterized": { name: "parameterized SQL query", plain: "Values go in separately ($1, $2...), so the database never treats user input as SQL. This is what stops SQL injection." },
  "sql-injection": { name: "SQL injection risk", plain: "User input glued into SQL text can change the command itself (for example, delete a table). Use $1 placeholders with a values array instead." },
  "hardcoded-secret": { name: "hard-coded secret", plain: "A key or password written directly in the code. Anyone who sees the code (Git, GitHub, a screenshot) can use it. Put it in .env and read it with process.env.NAME." },
  "json": { name: "JSON", plain: "Turns objects into text (stringify) or text back into objects (parse)." },
};

const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const ARRAY_METHODS = new Set(["map", "filter", "reduce", "forEach", "find", "findIndex", "some", "every", "sort", "flatMap"]);
const STATUS_NAMES = { 200: "OK", 201: "Created", 204: "No Content", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict", 422: "Unprocessable", 500: "Internal Server Error" };
const SQL_START = /^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH)\b/i;
const MAX_NEW_PER_UPDATE = 4;

const isFunction = (n) => ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(n?.type);
const propName = (member) => (member?.type === "MemberExpression" ? (member.property.name ?? member.property.value) : null);
const objName = (member) => (member?.object?.type === "Identifier" ? member.object.name : null);
/** The name at the start of a chain: res.status(400).json → "res". */
function rootName(node) {
  while (node) {
    if (node.type === "Identifier") return node.name;
    node = node.type === "CallExpression" ? node.callee : node.type === "MemberExpression" ? node.object : null;
  }
  return null;
}

function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== "string") return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    const value = node[key];
    if (Array.isArray(value)) for (const child of value) walk(child, visit, node);
    else if (value && typeof value.type === "string") walk(value, visit, node);
  }
}

/** The text of a SQL string, or null. Also says whether values were glued in (injection risk). */
function sqlInfo(node, code) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return SQL_START.test(node.value) ? { text: node.value, glued: false } : null;
  if (node.type === "TemplateLiteral") {
    const text = node.quasis.map((q) => q.value.cooked).join("${}");
    return SQL_START.test(text) ? { text, glued: node.expressions.length > 0 } : null;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const text = code.slice(node.start, node.end);
    return SQL_START.test(text.replace(/^["'`]/, "")) ? { text, glued: true } : null;
  }
  return null;
}

/**
 * Everything worth naming in this code. Returns [{ key, id, line, label, level }].
 * key stays the same when you edit OTHER lines, so only really new things are announced.
 */
export function detectConstructs(code) {
  const { ast } = parseJs(code);
  if (!ast) return null; // half-typed: try again after the next pause
  const items = [];
  const seen = new Set();
  const snippet = (node, max = 50) => code.slice(node.start, node.end).replace(/\s+/g, " ").slice(0, max);
  const add = (id, node, label, detail = snippet(node), level = "info") => {
    const key = `${id}:${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ key, id, line: node.loc.start.line, label, level });
  };

  walk(ast, (node, parent) => {
    switch (node.type) {
      case "FunctionDeclaration": {
        const params = node.params.map((p) => snippet(p, 30)).join(", ");
        add(node.async ? "async-function" : "function-declaration", node, `${node.async ? "async function" : "function declaration"} ${node.id?.name ?? ""}(${params})`, node.id?.name ?? snippet(node));
        break;
      }
      case "ArrowFunctionExpression":
      case "FunctionExpression": {
        const named = parent?.type === "VariableDeclarator" ? parent.id.name : null;
        if (named) add(node.async ? "async-function" : node.type === "ArrowFunctionExpression" ? "arrow-function" : "function-expression", node,
          `${node.async ? "async " : ""}${node.type === "ArrowFunctionExpression" ? "arrow function" : "function expression"} ${named}`, named);
        // An inline async callback (like a route handler) is named by its parent instead: less noise.
        else if (node.async && parent?.type !== "CallExpression") add("async-function", node, "async function (inline)", snippet(node, 40));
        break;
      }
      case "AssignmentPattern":
        if (parent && isFunction(parent)) add("default-parameter", node, `default parameter ${snippet(node, 40)}`);
        break;
      case "RestElement":
        if (parent && isFunction(parent)) add("rest-parameter", node, `rest parameter ${snippet(node, 30)}`);
        break;
      case "AwaitExpression":
        add("await", node, `await ${snippet(node.argument, 40)}`);
        break;
      case "VariableDeclaration":
        for (const d of node.declarations) {
          if (d.id.type === "ObjectPattern") add("destructuring-object", d, `object destructuring ${snippet(d.id, 40)}`);
          else if (d.id.type === "ArrayPattern") add("destructuring-array", d, `array destructuring ${snippet(d.id, 40)}`);
          else if (d.id.type === "Identifier" && !isFunction(d.init)) {
            add(node.kind === "const" ? "variable-const" : "variable-let", d, `${node.kind === "const" ? "constant" : "variable"} ${d.id.name}`, d.id.name);
          }
        }
        break;
      case "TemplateLiteral":
        if (node.expressions.length && parent?.type !== "TaggedTemplateExpression" && !sqlInfo(node, code)) add("template-literal", node, `template literal ${snippet(node, 40)}`);
        break;
      case "SpreadElement":
        add("spread", node, `spread ${snippet(node, 30)}`);
        break;
      case "IfStatement":
        if (parent?.type !== "IfStatement" || parent.alternate !== node) add("if-statement", node, `if (${snippet(node.test, 40)})`, snippet(node.test));
        break;
      case "ConditionalExpression":
        add("ternary", node, `ternary ${snippet(node, 40)}`);
        break;
      case "SwitchStatement":
        add("switch", node, `switch (${snippet(node.discriminant, 30)})`, snippet(node.discriminant));
        break;
      case "ForStatement":
        add("for-loop", node, `for loop (${snippet(node, 40).replace(/^for\s*\(/, "").replace(/\)\s*\{?.*$/, "")})`, snippet(node, 40));
        break;
      case "ForOfStatement":
        add("for-of", node, `for...of over ${snippet(node.right, 30)}`, snippet(node.right));
        break;
      case "ForInStatement":
        add("for-in", node, `for...in over ${snippet(node.right, 30)}`, snippet(node.right));
        break;
      case "WhileStatement":
      case "DoWhileStatement":
        add("while-loop", node, `while (${snippet(node.test, 40)})`, snippet(node.test));
        break;
      case "TryStatement":
        add("try-catch", node, node.finalizer ? "try/catch/finally" : "try/catch", snippet(node, 40));
        break;
      case "ThrowStatement":
        add("throw", node, `throw ${snippet(node.argument, 40)}`);
        break;
      case "ClassDeclaration":
        add("class", node, `class ${node.id?.name ?? ""}`, node.id?.name ?? snippet(node));
        if (node.superClass) add("inheritance", node, `class ${node.id?.name} extends ${snippet(node.superClass, 30)}`, `${node.id?.name}<${snippet(node.superClass)}`);
        break;
      case "ImportDeclaration":
        add("import", node, `import from "${node.source.value}"`, node.source.value);
        break;
      case "ExportNamedDeclaration":
      case "ExportDefaultDeclaration":
        add("export", node, `export ${snippet(node, 40).replace(/^export\s+/, "")}`);
        break;
      case "AssignmentExpression":
        if (code.slice(node.left.start, node.left.end).startsWith("module.exports")) add("export", node, `module.exports = ${snippet(node.right, 30)}`, "module.exports");
        break;
      case "NewExpression": {
        const name = node.callee.name ?? propName(node.callee);
        if (name === "Pool" || name === "Client") add("pg-pool", node, `PostgreSQL ${name === "Pool" ? "connection pool" : "client"} (new ${name})`, name);
        if (name === "Promise") add("promise", node, "new Promise", snippet(node, 40));
        break;
      }
      case "MemberExpression": {
        const obj = objName(node);
        const prop = propName(node);
        if ((obj === "req" || obj === "request") && prop === "body") add("request-body", node, "request body (req.body)", "body");
        if ((obj === "req" || obj === "request") && prop === "params") add("request-params", node, "route parameters (req.params)", "params");
        if ((obj === "req" || obj === "request") && prop === "query") add("request-query", node, "query string (req.query)", "query");
        if (node.object?.type === "MemberExpression" && code.slice(node.object.start, node.object.end) === "process.env") add("env-var", node, `environment variable ${prop}`, prop);
        break;
      }
      case "CallExpression":
        detectCall(node, code, add, snippet);
        break;
      default:
        break;
    }
  });
  // M0 Step 2: hard-coded secrets, found with privacy.js (the same rules as the commit scanner).
  // The key is "rule#n", so it stays the same when other lines move, and it never holds the value.
  const perRule = new Map();
  for (const s of scanSecrets(code)) {
    const n = (perRule.get(s.rule) ?? 0) + 1;
    perRule.set(s.rule, n);
    const what = s.rule === "secret-assignment" ? "secret" : s.label;
    items.push({ key: `hardcoded-secret:${s.rule}#${n}`, id: "hardcoded-secret", line: s.line, label: `🔑 Hard-coded ${what}: move it to .env and read it with process.env`, level: "warn" });
  }
  return items.sort((a, b) => a.line - b.line);
}

function detectCall(node, code, add, snippet) {
  const callee = node.callee;
  const args = node.arguments;
  if (callee.type === "Identifier") {
    if (callee.name === "require" && args[0]?.type === "Literal") add("require", node, `require("${args[0].value}")`, String(args[0].value));
    if (callee.name === "express" && !args.length) add("express-app", node, "Express app (express())", "express()");
    if (callee.name === "Router") add("router", node, "Express router (Router())", "Router()");
    if ((callee.name === "setTimeout" || callee.name === "setInterval") && isFunction(args[0])) add("callback", node, `callback passed to ${callee.name}`, `${callee.name}:${snippet(args[0], 20)}`);
    return;
  }
  if (callee.type !== "MemberExpression") return;
  const method = propName(callee);
  const obj = objName(callee);
  const calleeText = code.slice(callee.start, callee.end);

  if (calleeText === "express.Router") return add("router", node, "Express router (express.Router())", "express.Router()");
  if (calleeText === "JSON.parse" || calleeText === "JSON.stringify") return add("json", node, calleeText, calleeText);
  if (ROUTE_METHODS.has(method) && obj && args.length >= 2 && args.some(isFunction) && ["Literal", "TemplateLiteral"].includes(args[0]?.type)) {
    const routePath = args[0].type === "Literal" ? args[0].value : snippet(args[0], 40);
    const handler = args.findLast(isFunction);
    return add("route-handler", node, `Express route handler${handler?.async ? " (async)" : ""}: ${method.toUpperCase()} ${routePath}`, `${obj}.${method} ${routePath}`);
  }
  if (method === "use" && obj && args.length) {
    const where = args[0]?.type === "Literal" ? ` on ${args[0].value}` : "";
    return add("middleware", node, `middleware${where}: ${snippet(args.at(-1), 30)}`, snippet(node, 60));
  }
  if (method === "listen" && obj && args.length) return add("listen", node, `server starts listening (port ${snippet(args[0], 20)})`, `${obj}.listen`);
  if (["res", "response"].includes(rootName(callee.object)) && (method === "json" || method === "send")) return add("json-response", node, `${method === "json" ? "JSON response" : "response"} res.${method}(${snippet(args[0] ?? node, 25)})`, snippet(node, 60));
  if (method === "status" && callee.object?.type === "Identifier" && ["res", "response"].includes(obj) && args[0]?.type === "Literal") {
    const code3 = args[0].value;
    return add("status-code", node, `HTTP status ${code3}${STATUS_NAMES[code3] ? ` ${STATUS_NAMES[code3]}` : ""}`, String(code3));
  }
  if (method === "query" && args.length) {
    const sql = sqlInfo(args[0], code);
    if (sql) {
      const verb = sql.text.trim().replace(/^["'`]+/, "").split(/\s+/)[0].toUpperCase();
      if (sql.glued) return add("sql-injection", node, `⚠ SQL built from strings (${verb}): SQL injection risk. Use $1 placeholders`, snippet(args[0], 60), "warn");
      if (/\$\d/.test(sql.text) && args[1]) return add("sql-parameterized", node, `parameterized SQL query (${verb} with $1...)`, snippet(args[0], 60));
      return add("sql-query", node, `SQL query (${verb})`, snippet(args[0], 60));
    }
  }
  if (method === "then") return add("promise-then", node, `.then(${snippet(args[0] ?? node, 25)})`, snippet(node, 60));
  if (ARRAY_METHODS.has(method) && args.length && (isFunction(args[0]) || method === "sort")) return add("array-method", node, `array method .${method}()`, `${snippet(callee.object, 30)}.${method}`);
  return undefined;
}

/** "In this file: 3 route handlers, 2 functions, 1 SQL query" for the first look at a file. */
export function summarize(items) {
  const counts = new Map();
  for (const item of items) {
    if (item.id.startsWith("variable-")) continue; // too common to be interesting in a summary
    const name = TERMS[item.id].name;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const parts = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, n]) => `${n} ${name}${n > 1 && !/s$|\)$/.test(name) ? "s" : ""}`);
  const warnings = items.filter((i) => i.level === "warn").length;
  return parts.length ? `In this file: ${parts.join(", ")}${warnings ? `. ⚠ ${warnings} thing${warnings > 1 ? "s" : ""} to fix` : ""}.` : "";
}

/**
 * Remembers what each file contained, and announces only what's NEW since your last pause.
 * mentor emits "live" events: { file, line, items: [{ line, label, term, plain, level }], summary }.
 */
export class LiveCommentator {
  constructor(mentor) {
    this.mentor = mentor;
    this.known = new Map(); // file -> Set of keys already seen
    this.recent = [];       // the latest comments, for the window when it opens
    mentor.liveCommentator = this;
    mentor.on("editor", () => this.onEditor());
  }

  onEditor() {
    const e = this.mentor.activeEditor();
    if (!e || typeof e.content !== "string" || !/\.(c|m)?js$/i.test(e.file)) return;
    const event = this.update(e.file, e.content);
    if (!event) return;
    this.mentor.emit("live", event);
    if (this.mentor.editorConnected && event.items.length) {
      this.mentor.pushEditorEvent("live", { path: e.file, items: event.items.map(({ line, label, level }) => ({ line, label, level })) });
    }
  }

  /** Returns the event to show, or null when nothing new (or the code doesn't parse yet). */
  update(file, code) {
    const items = detectConstructs(code);
    if (!items) return null;
    const before = this.known.get(file);
    this.known.set(file, new Set(items.map((i) => i.key)));
    const label = this.mentor.label?.(file) ?? path.basename(file);
    const explain = (i) => ({ line: i.line, label: i.label, term: TERMS[i.id].name, plain: TERMS[i.id].plain, level: i.level });
    if (!before) {
      // First look at this file: one summary line (+ any warnings), not 50 comments.
      const summary = summarize(items);
      if (!summary) return null;
      const event = { file: label, summary, items: items.filter((i) => i.level === "warn").slice(0, MAX_NEW_PER_UPDATE).map(explain), at: Date.now() };
      this.remember(event);
      return event;
    }
    const fresh = items.filter((i) => !before.has(i.key));
    if (!fresh.length) return null;
    // Warnings first, then the most interesting things (functions, routes) over plain variables.
    const rank = (i) => (i.level === "warn" ? 0 : i.id.startsWith("variable-") ? 2 : 1);
    const chosen = [...fresh].sort((a, b) => rank(a) - rank(b) || a.line - b.line).slice(0, MAX_NEW_PER_UPDATE);
    const event = {
      file: label,
      summary: fresh.length > MAX_NEW_PER_UPDATE ? `You added ${fresh.length} things. The main ones:` : "",
      items: chosen.sort((a, b) => a.line - b.line).map(explain),
      at: Date.now(),
    };
    this.remember(event);
    return event;
  }

  remember(event) {
    this.recent.push(event);
    if (this.recent.length > 12) this.recent.shift();
  }
}
