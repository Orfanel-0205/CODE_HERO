// The code reader. It reads your code's STRUCTURE with acorn (a real JavaScript parser),
// so Kiritan knows which concepts you use and can spot common beginner mistakes.
// No AI and no guessing: comments and strings can't fool it, because it understands the code.

import * as acorn from "acorn";

const PARSE_OPTIONS = {
  ecmaVersion: "latest",
  locations: true,
  allowHashBang: true,
  allowReturnOutsideFunction: true,
  allowAwaitOutsideFunction: true,
};

// Everything Node.js already knows about (console, Math, setTimeout, require...).
const NODE_GLOBALS = new Set([
  ...Object.getOwnPropertyNames(globalThis),
  "require", "module", "exports", "__dirname", "__filename", "arguments", "undefined", "NaN", "Infinity",
]);

/** Parses JavaScript. Returns { ast, error: { message, line } }. */
export function parseJs(code) {
  let lastError = null;
  for (const sourceType of ["script", "module"]) {
    try {
      return { ast: acorn.parse(code, { ...PARSE_OPTIONS, sourceType }), error: null };
    } catch (err) {
      lastError = err;
    }
  }
  return { ast: null, error: { message: lastError.message.replace(/\s*\(\d+:\d+\)$/, ""), line: lastError.loc?.line ?? null } };
}

/** True if a piece of text is real JavaScript, not plain-English pseudocode. Used to enforce hint levels. */
export function looksLikeCode(text) {
  const trimmed = String(text).trim();
  if (trimmed.length < 6) return false;
  const jsSignals = /\b(const|let|var|function|return|class|new|await)\b|=>|console\.|\b(for|if|while|switch)\s*\(|[{};]/;
  return jsSignals.test(trimmed) && Boolean(parseJs(trimmed).ast);
}

function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== "string") return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit, node);
    } else if (value && typeof value.type === "string") {
      walk(value, visit, node);
    }
  }
}

function patternNames(pattern, into) {
  if (!pattern) return;
  switch (pattern.type) {
    case "Identifier": into.add(pattern.name); break;
    case "ObjectPattern": for (const p of pattern.properties) patternNames(p.type === "RestElement" ? p.argument : p.value, into); break;
    case "ArrayPattern": for (const p of pattern.elements) patternNames(p, into); break;
    case "RestElement": patternNames(pattern.argument, into); break;
    case "AssignmentPattern": patternNames(pattern.left, into); break;
    default: break;
  }
}

const isFunction = (node) => ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node?.type);

// Does this function give a value back? (Returns inside nested functions don't count.)
function returnsValue(fn) {
  if (fn.type === "ArrowFunctionExpression" && fn.expression) return true;
  let found = false;
  const visit = (node) => {
    if (found || !node || typeof node.type !== "string") return;
    if (node !== fn && isFunction(node)) return;
    if (node.type === "ReturnStatement" && node.argument) {
      found = true;
      return;
    }
    for (const key of Object.keys(node)) {
      if (key === "loc") continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value.type === "string") visit(value);
    }
  };
  visit(fn.body);
  return found;
}

/**
 * Reads the code and returns:
 * { ok, parseError, concepts: [{ id, lines }], mistakes: [{ id, line, message, severity }], functions: [{ name, startLine, endLine, returnsValue }] }
 */
export function analyzeCode(code, { env = "auto" } = {}) {
  const { ast, error } = parseJs(String(code ?? ""));
  if (!ast) return { ok: false, parseError: error, concepts: [], mistakes: [], functions: [] };

  const browser = env === "browser" || (env === "auto" && /\b(document|window)\./.test(code));
  const concepts = new Map();
  const add = (id, node) => {
    if (!concepts.has(id)) concepts.set(id, new Set());
    concepts.get(id).add(node.loc.start.line);
  };
  const declared = new Set();
  const declaredKinds = new Map(); // name -> Set of "const" | "let" | "var" | "function" | "param"
  const noteKind = (names, kind) => {
    for (const name of names) {
      declared.add(name);
      if (!declaredKinds.has(name)) declaredKinds.set(name, new Set());
      declaredKinds.get(name).add(kind);
    }
  };
  const functions = [];
  const functionsWithoutReturn = new Set();
  const calls = [];
  const assignments = [];

  walk(ast, (node, parent) => {
    switch (node.type) {
      case "VariableDeclaration": {
        add("variables", node);
        for (const d of node.declarations) {
          const names = new Set();
          patternNames(d.id, names);
          noteKind(names, node.kind);
          if (d.id.type === "Identifier" && isFunction(d.init)) {
            functions.push({ name: d.id.name, startLine: node.loc.start.line, endLine: node.loc.end.line, returnsValue: returnsValue(d.init) });
            if (!returnsValue(d.init)) functionsWithoutReturn.add(d.id.name);
          }
        }
        break;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        add("functions", node);
        if (node.id) noteKind([node.id.name], "function");
        const params = new Set();
        for (const p of node.params) patternNames(p, params);
        noteKind(params, "param");
        if (node.params.length) add("parameters-return", node);
        if (node.params.some((p) => p.type === "AssignmentPattern")) add("default-parameters", node);
        if (node.type === "FunctionDeclaration" && node.id) {
          const gives = returnsValue(node);
          functions.push({ name: node.id.name, startLine: node.loc.start.line, endLine: node.loc.end.line, returnsValue: gives });
          if (!gives) functionsWithoutReturn.add(node.id.name);
        }
        if (node.async) add("async", node);
        break;
      }
      case "ReturnStatement": if (node.argument) add("parameters-return", node); break;
      case "ClassDeclaration": add("classes", node); if (node.id) noteKind([node.id.name], "class"); break;
      case "CatchClause": { const names = new Set(); patternNames(node.param, names); noteKind(names, "param"); add("errors", node); break; }
      case "TryStatement": case "ThrowStatement": add("errors", node); break;
      case "ImportDeclaration": { add("modules", node); noteKind(node.specifiers.map((s) => s.local.name), "import"); break; }
      case "TemplateLiteral": if (node.expressions.length) add("template-strings", node); else add("strings", node); break;
      case "Literal":
        if (typeof node.value === "string" && parent?.type !== "ImportDeclaration") add("strings", node);
        else if (typeof node.value === "number") add("numbers", node);
        break;
      case "BinaryExpression":
        if (["+", "-", "*", "/", "%", "**"].includes(node.operator)) add("numbers", node);
        if (["===", "!==", "<", ">", "<=", ">=", "==", "!="].includes(node.operator)) add("comparison", node);
        break;
      case "LogicalExpression": add("comparison", node); break;
      case "IfStatement": case "ConditionalExpression": case "SwitchStatement": add("conditions", node); break;
      case "ForStatement": case "WhileStatement": case "DoWhileStatement": case "ForOfStatement": case "ForInStatement": add("loops", node); break;
      case "ArrayExpression": add("arrays", node); break;
      case "ObjectExpression": add("objects", node); break;
      case "AwaitExpression": add("async", node); break;
      case "CallExpression": {
        calls.push({ node, parent });
        const callee = node.callee;
        if (callee.type === "MemberExpression" && callee.object.type === "Identifier" && callee.object.name === "console") add("console-output", node);
        if (callee.type === "MemberExpression" && !callee.computed && ["push", "pop", "map", "filter", "forEach", "reduce", "find", "includes", "indexOf", "slice", "join", "sort"].includes(callee.property.name)) add("arrays", node);
        if (callee.type === "Identifier" && callee.name === "require") add("modules", node);
        if (callee.type === "MemberExpression" && !callee.computed && callee.property.name === "then") add("async", node);
        break;
      }
      case "MemberExpression":
        if (!node.computed && node.property.name === "length") add("arrays", node);
        if (node.computed && node.property.type !== "Literal" && node.property.type !== "TemplateLiteral") add("arrays", node);
        break;
      case "AssignmentExpression": case "UpdateExpression": assignments.push(node); break;
      default: break;
    }
  });

  const mistakes = [];
  const line = (node) => node.loc.start.line;

  // 1. Calling something that doesn't exist (like print() in Node.js).
  if (!browser) {
    const unknown = new Map();
    for (const { node } of calls) {
      const callee = node.callee;
      if (callee.type === "Identifier" && !declared.has(callee.name) && !NODE_GLOBALS.has(callee.name)) {
        if (!unknown.has(callee.name)) unknown.set(callee.name, []);
        unknown.get(callee.name).push(line(node));
      }
    }
    for (const [name, lines] of unknown) {
      mistakes.push({
        id: "unknown-function", name, line: lines[0], lines, severity: "error",
        message: `\`${name}()\` isn't defined anywhere in this file and isn't built into JavaScript (Node.js)${lines.length > 1 ? ` (lines ${lines.join(", ")})` : ""}.`,
      });
    }
  }

  // 2. Using a function's result when the function never returns anything.
  //    (A call that is just an arrow function's body, like () => log(x), doesn't "use" the result.)
  for (const { node, parent } of calls) {
    const callee = node.callee;
    const discarded = parent?.type === "ExpressionStatement" || (parent?.type === "ArrowFunctionExpression" && parent.body === node);
    if (callee.type === "Identifier" && functionsWithoutReturn.has(callee.name) && !discarded) {
      mistakes.push({
        id: "uses-missing-return", name: callee.name, line: line(node), severity: "error",
        message: `\`${callee.name}()\` doesn't return anything, so using its result gives \`undefined\`.`,
      });
    }
  }

  walk(ast, (node) => {
    // 3. "=" (assign) inside a condition, where "===" (compare) was meant.
    const conditionOf = { IfStatement: "test", WhileStatement: "test", DoWhileStatement: "test", ConditionalExpression: "test", ForStatement: "test" }[node.type];
    if (conditionOf && node[conditionOf]?.type === "AssignmentExpression" && node[conditionOf].operator === "=") {
      mistakes.push({
        id: "assignment-in-condition", line: line(node), severity: "error",
        message: `Line ${line(node)} uses \`=\` (which assigns) inside a condition. To compare, use \`===\`.`,
      });
    }
    // 4. A loop that goes one step past the end: i <= list.length
    if (node.type === "ForStatement" && node.test?.type === "BinaryExpression" && node.test.operator === "<=") {
      const right = node.test.right;
      if (right.type === "MemberExpression" && !right.computed && right.property.name === "length") {
        mistakes.push({
          id: "loop-past-end", line: line(node), severity: "error",
          message: "`<= .length` goes one step past the last item (the last index is length - 1), so you read `undefined`. Use `<`.",
        });
      }
    }
    // 5. == and != convert types before comparing.
    if (node.type === "BinaryExpression" && (node.operator === "==" || node.operator === "!=")) {
      const isNull = (n) => n.type === "Literal" && n.value === null;
      if (!isNull(node.left) && !isNull(node.right)) {
        mistakes.push({
          id: "loose-equality", line: line(node), severity: "note",
          message: `\`${node.operator}\` converts types before comparing ("5" == 5 is true). \`${node.operator}=\` is safer.`,
        });
      }
    }
  });

  // 6. Changing a const.
  for (const node of assignments) {
    const target = node.type === "UpdateExpression" ? node.argument : node.left;
    if (target?.type !== "Identifier") continue;
    const kinds = declaredKinds.get(target.name);
    if (kinds && kinds.size === 1 && kinds.has("const")) {
      mistakes.push({
        id: "const-reassign", name: target.name, line: line(node), severity: "error",
        message: `\`${target.name}\` is a \`const\`, so it can't be changed. Use \`let\` if it needs to change.`,
      });
    }
  }

  mistakes.sort((a, b) => a.line - b.line);
  return {
    ok: true,
    parseError: null,
    concepts: [...concepts.entries()].map(([id, lines]) => ({ id, lines: [...lines].sort((a, b) => a - b) }))
      .sort((a, b) => a.lines[0] - b.lines[0]),
    mistakes,
    functions,
  };
}

/** The analysis as plain text, for the AI's prompt (these are facts, not guesses). */
export function describeAnalysis(analysis, conceptName = (id) => id) {
  if (!analysis) return "";
  if (!analysis.ok) return `Code analysis: the code can't be parsed (line ${analysis.parseError?.line ?? "?"}: ${analysis.parseError?.message}).`;
  const lines = ["Code analysis (exact, from parsing the code):"];
  if (analysis.concepts.length) {
    lines.push(`- Concepts used: ${analysis.concepts.map((c) => `${conceptName(c.id)} (line ${c.lines.slice(0, 3).join(", ")}${c.lines.length > 3 ? "…" : ""})`).join(", ")}`);
  }
  for (const m of analysis.mistakes) lines.push(`- Line ${m.line}: ${m.message}`);
  if (!analysis.mistakes.length) lines.push("- No common beginner mistakes detected (that doesn't mean the logic is right).");
  return lines.join("\n");
}
