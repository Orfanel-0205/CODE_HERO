// The mentor's brain. It watches your files, checks your code, talks to the AI, and announces what happens.
// Both the floating app (app/main.js) and the terminal version (index.js) use it.
// It never prints or speaks by itself: it emits events, and each front-end shows them its own way.
//
// Principle: code verifies, AI explains.
//   verify.js  runs real checks (syntax, and running lesson files) → facts
//   ai.js      asks the local AI to explain                        → words
//   guards.js  removes anything the AI claims that the facts don't support

import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import * as ai from "./ai.js";
import { describeCloudError, cloudMaxTokens, fitMaxTokens, CloudError, DEFAULT_ENV_FILE } from "./cloud.js";
import { createRegistry } from "./providers/registry.js";
import { chooseRoute, describeDestination } from "./providers/router.js";
import { classifyRequest, GENERAL_KIND } from "./providers/policy.js";
import { describeProviderError } from "./providers/errors.js";
import { withRetries } from "./providers/reliability.js";
import { newHealthState, recordFailure, recordSuccess, recordLimits, limitProblem, healthCheckPassed, isProbe, HealthMonitor } from "./providers/health.js";
import { emptyStore, recordUsage, pruneDays, sanitizeStore, providerDay, estimateTokens } from "./providers/usage.js";
import { createSqlChecker, readDatabaseUrl, usesExamplePassword } from "./db.js";
import * as prompts from "./prompts.js";
import * as screen from "./screen.js";
import { findErrors } from "./errors.js";
import { factCheck, hideLongCode, stripCopiedLineNumbers } from "./guards.js";
import { analyzeCode, describeAnalysis } from "./analysis.js";
import { findExercise, runExerciseTests, testsProveIt, describeTests } from "./exercises.js";
import { conceptName } from "./curriculum.js";
import {
  protectMessages, scanSecrets, scrubText, scrubDeep, registerKnownSecrets, forgetKnownSecrets, knownSecretsFromEnv, withArticle,
} from "./privacy.js";
import { AuditLog, defaultSecureDir, windowsAcl, WITNESS_FILE } from "./audit.js";
import { WorkContext, RECIPES, validateFilePath, normalizeSelection, clipText } from "./workcontext.js";
import { Sandbox, defaultSandboxRoot } from "./sandbox.js";
import * as firewall from "./sandbox/firewall.js";
import {
  verifyFile, describeEvidence, summarizeEvidence, provedWorking, rawEvidenceText, syntaxCheckCode,
  runSnippet, isLessonFile,
} from "./verify.js";

export const MENTOR_DIR = import.meta.dirname;
export const ROOT = path.resolve(MENTOR_DIR, "..");
export const LOG_DIR = path.join(MENTOR_DIR, "logs");

const MAX_WAITING_REQUESTS = 10;

// Privacy rule: jobs that contain text read from your SCREEN never go to the cloud.
// This is fixed in code on purpose (not a setting), and a test checks it. It lives in the router (M1 Step 2).
export { LOCAL_ONLY_KINDS } from "./providers/router.js";

// Folders that are never reviewed (installed packages, build output, and so on).
const IGNORED_FOLDERS = new Set([
  "node_modules", ".git", "dist", "build", ".next", "vendor",
  "__pycache__", ".venv", "venv", "coverage",
]);

export const LANGUAGES = {
  ".js": "JavaScript", ".mjs": "JavaScript", ".cjs": "JavaScript",
  ".jsx": "React (JSX)", ".ts": "TypeScript", ".tsx": "React (TSX)",
  ".py": "Python", ".php": "PHP", ".html": "HTML", ".css": "CSS", ".sql": "SQL",
};

// Default settings. Anything in config.json overrides these.
const DEFAULT_CONFIG = {
  ollamaUrl: "http://localhost:11434",
  everydayModel: "gemma3:4b",
  seniorModel: "gpt-oss:20b",
  visionModel: "gemma3:4b",
  watchFolders: ["lessons", "projects"],
  fileTypes: Object.keys(LANGUAGES),
  autoReview: true,
  reviewMode: "learning",      // "learning" (hints) or "engineering" (full A–F review)
  characterName: "Kiritan",
  voice: true,
  voiceEngine: "voicevox",     // "voicevox" (character voice) or "windows"
  voiceLanguage: "english",    // "english" or "japanese"
  voiceRate: 0,
  voiceName: "",
  voicevox: {
    url: "http://127.0.0.1:50021",
    speakerId: 108,
    speakerUuid: "1bd6b32b-d650-4072-bbe5-1d0ef4aaa28b",
    speed: 1.0,
    enginePath: "",
    useGpu: true,
    autoStart: true,
  },
  screenWatch: {
    enabledAtStart: false,
    everySeconds: 60,
    apps: ["Code", "Cursor", "WindowsTerminal", "powershell", "pwsh", "cmd"],
    minChangeBits: 12,
    speakCooldownSeconds: 120,
  },
  verify: {
    runLessonFiles: true,      // run files in lessons/ to see real errors (never project files)
    timeoutSeconds: 5,
    nodePath: "node",
  },
  voiceInput: {
    engine: "auto",            // "auto" (Whisper if installed, else Windows), "windows", "whisper" or "off"
    hotkey: "Control+Alt+Space", // works even while you're typing in VS Code
    whisperModel: "ggml-base.en.bin",
    maxSeconds: 15,
  },
  vscode: {
    enabled: true,             // start the bridge so the VS Code extension can connect
    explainTerminalErrors: true, // explain a failed `node ...` in VS Code's terminal automatically
    disconnectAfterSeconds: 60,
  },
  cloud: {
    enabled: true,             // used only when mentor/.env has GROQ_API_KEY=..., and since M1 only for 🌐 general questions
    provider: "groq",
    url: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b", // chosen by the benchmark (docs/phase-4.5-report.md)
    reasoningEffort: "low",    // gpt-oss: "low" (fast), "medium" or "high" (Senior mode uses "high")
    timeoutSeconds: 60,
  },
  privacy: {
    // M1 decision 3: a provider that MAY train on what you send is never used unless you set this to true, and even
    // then only for general questions you mark "no code", and never as a fallback. No such provider exists today.
    mayTrainProviders: false,
  },
  reliability: {
    // M1 Step 4 (providers/reliability.js and providers/health.js).
    cloudRetries: 2,               // temporary failures only (network, 5xx, a short rate limit), never after the first word
    retryBaseMs: 500,              // backoff: 0.5 s, 1 s, ... with jitter, at most retryMaxMs
    retryMaxMs: 4000,
    shortRateLimitWaitSeconds: 5,  // a 429 that asks to wait longer isn't retried: the provider pauses instead
    circuitOpenSeconds: 60,        // after a failed request: paused 60 s, doubling up to circuitMaxOpenSeconds
    circuitMaxOpenSeconds: 600,
    healthCheckSeconds: 60,        // while a provider is down: a free model-list check, 60 s doubling up to 10 min
    healthCheckMaxSeconds: 600,
    ollamaFirstTokenSeconds: 240,  // the first model load takes ~90 s
    ollamaIdleSeconds: 90,         // the answer stopped for this long → give up (Stop still works at any time)
  },
  audit: {
    enabled: true,             // M0 Step 3: a signed, chained log of what Kiritan does (detection, not prevention)
    maxSegmentMB: 5,           // a new file every 5 MB
    retentionDays: 365,        // older closed files are pruned (each prune is recorded first)
  },
  logs: {
    retentionDays: 90,         // M0 Step 7: daily logs/<date>.md older than this are deleted (each deletion is audited first)
  },
  hideFromScreenshots: true,
  waitAfterSaveSeconds: 3,
  keepModelLoadedMinutes: 5,
  contextSize: 4096,
  engineeringContextSize: 8192,
  maxFileKB: 60,
};
const GROUP_SETTINGS = ["voicevox", "screenWatch", "verify", "vscode", "voiceInput", "cloud", "privacy", "reliability", "audit", "logs"];

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    reject(abortError());
  }, { once: true });
});
const hashOf = (text) => crypto.createHash("sha1").update(text).digest("hex");

function abortError() {
  const err = new Error("Cancelled");
  err.name = "AbortError";
  return err;
}

function localDay(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Reads config.json and fills in defaults. overrides win over the file (tests use this). */
export function loadConfig(overrides = {}, { file = path.join(MENTOR_DIR, "config.json") } = {}) {
  let user = {};
  if (file) {
    try {
      user = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      if (err.code !== "ENOENT") console.warn(`Couldn't read config.json (${err.message}). Using default settings.`);
    }
  }
  const config = { ...DEFAULT_CONFIG, ...user, ...overrides };
  // Group settings (like "voicevox") are merged one level deep, so you can change just one value.
  for (const key of GROUP_SETTINGS) {
    config[key] = { ...DEFAULT_CONFIG[key], ...(user[key] ?? {}), ...(overrides[key] ?? {}) };
  }
  if (process.env.MENTOR_OLLAMA_URL) config.ollamaUrl = process.env.MENTOR_OLLAMA_URL;
  if (process.env.MENTOR_GROQ_URL) config.cloud.url = process.env.MENTOR_GROQ_URL; // tests use a fake Groq
  if (process.env.MENTOR_NODE_PATH) config.verify.nodePath = process.env.MENTOR_NODE_PATH; // the fail-closed window test
  return config;
}

// Where the Groq key is read from. Tests never read your real .env: under `node --test`
// (NODE_TEST_CONTEXT is set) only an explicit MENTOR_ENV_FILE counts.
function defaultEnvFile() {
  if (process.env.MENTOR_ENV_FILE !== undefined) return process.env.MENTOR_ENV_FILE || null;
  return process.env.NODE_TEST_CONTEXT ? null : DEFAULT_ENV_FILE;
}

const shortModel = (name) => String(name).replace(/^[\w-]+\//, ""); // "openai/gpt-oss-120b" → "gpt-oss-120b"

// M0 Step 2: the exact secret values in mentor/.env (keys, the database password). Never logged or shown.
function readKnownSecrets(file) {
  if (!file) return [];
  try {
    return knownSecretsFromEnv(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

/**
 * Hard-coded secrets in your code, found by code (not the AI): one warning per finding, never the value.
 * Shown with reviews; the AI itself only ever saw a placeholder.
 */
export function secretWarningsFor(code) {
  return scanSecrets(code).slice(0, 5).map((s) => `🔑 Line ${s.line} has ${withArticle(s.label)} in the code. Anyone who sees the code (Git, GitHub, a screenshot) gets it: move it to .env and read it with process.env.NAME. (Found by code; the AI only saw a placeholder.)`);
}

/** For logs/errors.log and the window: a crash with secrets hidden and your home folder as "~". */
export function describeCrash(kind, err, now = new Date()) {
  return {
    line: scrubText(`${now.toISOString()} ${kind}: ${err?.stack ?? err}\n`),
    message: scrubText(String(err?.message ?? err)),
  };
}

export function friendlyError(err) {
  const message = String(err?.message ?? err);
  if (/memory/i.test(message)) {
    return "Not enough memory for this model. Close big apps (like Chrome or games) and try again, or switch back to everyday mode.";
  }
  if (/fetch failed|ECONNREFUSED/i.test(message)) {
    return "Lost the connection to Ollama. Is the Ollama app still running?";
  }
  return `Something went wrong: ${message}`;
}

export class Mentor extends EventEmitter {
  /**
   * options (all optional, mainly for tests):
   * - config: settings (default: config.json)
   * - root: the CODE_HERO folder
   * - logDir: where logs are saved (or set MENTOR_LOG_DIR)
   * - deps: replacements for captureScreen / captureIfCoding / verifyFile
   */
  constructor({ config, root = ROOT, logDir = process.env.MENTOR_LOG_DIR || LOG_DIR, deps = {}, envFile = defaultEnvFile(), secureDir = null, sandboxRoot = null } = {}) {
    super();
    this.config = config ?? loadConfig();
    this.config.cloud ??= { ...DEFAULT_CONFIG.cloud };
    this.config.privacy ??= { ...DEFAULT_CONFIG.privacy };
    this.config.reliability = { ...DEFAULT_CONFIG.reliability, ...(this.config.reliability ?? {}) };
    // M1 Step 2: the providers come from the registry. Ollama (this laptop) always; the cloud brain (Groq) only when
    // a key was found. The key goes straight from .env into the client and stays there.
    this.providers = createRegistry({ config: this.config, envFile, cloudClient: deps.cloud });
    this.ollama = this.providers.local;
    this.cloud = this.providers.cloud;
    // M1 Step 4: pauses, the circuit breaker, "switched off" and the last limit headers (providers/health.js).
    this.cloudState = newHealthState();
    this.healthSchedule = deps.healthSchedule; // tests drive the health checks themselves (no real waiting)
    this.retrySleep = deps.sleep;              // and the waits between retries
    this.cloudMonitor = null;
    this.ollamaMonitor = null;
    // SQL checks (Phase 4.6): a limited user in a separate test database; every check is rolled back.
    const databaseUrl = readDatabaseUrl(envFile);
    this.sql = deps.sql ?? (databaseUrl ? createSqlChecker({ url: databaseUrl }) : null);
    this.dbExamplePassword = Boolean(databaseUrl && usesExamplePassword(databaseUrl));
    this.dbStatus = { configured: Boolean(this.sql), ok: null, text: this.sql ? "checking..." : "not set up" };
    this.auditStatus = { state: "off", message: "The audit log opens when Kiritan starts." };
    // M0 Step 2: whatever their format, the exact values from mentor/.env are hidden everywhere (AI requests, logs).
    this.knownSecrets = readKnownSecrets(envFile);
    registerKnownSecrets(this.knownSecrets);
    // M0 Step 3: the audit log. The key and anchor live outside the logs (%APPDATA%\CODE_HERO\audit-secure);
    // tests and window tests always use their own folder. Under `node --test`, permissions aren't touched.
    const realLog = path.resolve(logDir).toLowerCase() === path.resolve(LOG_DIR).toLowerCase();
    this.audit = new AuditLog({
      dir: path.join(logDir, "audit"),
      secureDir: secureDir ?? defaultSecureDir() ?? path.join(logDir, ".audit-secure"),
      acl: process.env.NODE_TEST_CONTEXT ? null : windowsAcl,
      witnessFile: realLog ? WITNESS_FILE : null,
      maxSegmentBytes: this.config.audit.maxSegmentMB * 1024 * 1024,
      retentionDays: this.config.audit.retentionDays,
      onError: (err) => this.info(`🛡 Couldn't write to the audit log: ${err.message}`, "warn"),
    });
    // M0 Step 5: every run of your code, Kiritan's code or tests goes through this sandbox (tier T1: a seat belt,
    // not a security boundary). Its self-test runs at start; if it fails, nothing is run at all (fail closed).
    // M0 Step 6 (optional T2): when the learner set up the firewall rules on this laptop, the sandbox runs its own
    // copy of node.exe (re-copied here after a Node update) and the self-test also checks the rules: fail closed.
    // Tests never use it (they'd depend on this machine's firewall).
    const t2 = process.env.NODE_TEST_CONTEXT || deps.sandbox ? null : firewall.readState();
    let sandboxNode = this.config.verify.nodePath;
    this.t2 = null;
    if (t2?.enabled) {
      try {
        const copy = firewall.ensureNodeCopy({ systemNode: this.config.verify.nodePath, copyPath: t2.program, state: t2 });
        if (copy.copied) firewall.writeState({ ...t2, source: copy.source, copiedAt: new Date().toISOString() });
        this.t2 = { program: t2.program, copied: copy.copied ? copy.reason : null };
      } catch (err) {
        this.t2 = { program: t2.program, copied: null, error: err.message }; // the self-test will report what's wrong
      }
      sandboxNode = t2.program;
    }
    this.sandbox = deps.sandbox ?? new Sandbox({
      root: sandboxRoot ?? defaultSandboxRoot() ?? path.join(logDir, ".sandbox"),
      nodePath: sandboxNode,
      acl: process.env.NODE_TEST_CONTEXT ? null : windowsAcl,
      extraChecks: this.t2 ? () => firewall.firewallChecks(this.t2.program) : null,
    });
    this.sandboxStatus = { state: "checking", message: "The sandbox self-test is running." };
    this.localAvailable = true;  // false when Ollama isn't running (Groq can still answer)
    // M1 Step 5: local usage per provider and day (numbers and fixed labels only). The old Groq-only file is read once
    // to carry today's numbers over, and never written again.
    this.usageFile = path.join(logDir, "provider-usage.json");
    this.legacyUsageFile = path.join(logDir, "cloud-usage.json");
    this.root = root;
    this.logDir = logDir;
    this.activityFile = path.join(logDir, "activity.jsonl");
    this.deps = {
      captureScreen: screen.captureScreen,
      captureIfCoding: screen.captureIfCoding,
      verifyFile,
      ...deps,
    };
    this.state = {
      mode: "everyday",        // "everyday" = fast model, "senior" = slower model that thinks harder
      reviewMode: this.config.reviewMode === "engineering" ? "engineering" : "learning",
      autoReview: this.config.autoReview,
      screenWatch: false,
      busy: false,             // true while a job is running
      loadedModel: null,       // the model currently in memory
      installedModels: [],
      capabilities: new Map(), // model -> ["completion", "thinking", ...]
      fileHashes: new Map(),   // file path -> fingerprint of its content, to skip saves with no changes
      lastScreenHash: null,
      lastErrorSignature: null,
      lastScreenSpokeAt: 0,
      watchBusy: false,
      lastTerminalSignature: null,
      lastTerminalAt: 0,
    };
    // M2 Step 1: WorkContext owns everything about what you're working on: VS Code windows and their editors, the
    // active window, terminal runs, and the last file saved this session (D1). In memory only. `editor`,
    // `editorConnected`, `lastTerminal` and `state.lastFile` below are thin wrappers around it (no second copy).
    this.workContext = new WorkContext({
      root,
      maxFileKB: this.config.maxFileKB,
      disconnectMs: this.config.vscode.disconnectAfterSeconds * 1000,
      now: deps.now ?? Date.now,
      // The code reader's facts (concepts and beginner mistakes), for JavaScript only: instant, no AI.
      analyze: (file, code) => (typeof code === "string" && /JavaScript/.test(LANGUAGES[path.extname(file).toLowerCase()] ?? "") ? analyzeCode(code) : null),
    });
    Object.defineProperty(this.state, "lastFile", {
      enumerable: true,
      get: () => this.workContext.lastSavedFile(),
      set: (file) => { if (file) this.workContext.noteSaved(file); else this.workContext.clearSaved(); },
    });
    this.editorWasConnected = false;
    this.lastContext = null;   // M2 Step 3: what went with the last AI request (labels and sizes only, never contents)
    this.connectionTimer = null;
    this.queue = [];           // jobs waiting their turn
    this.current = null;       // { job, controller } for the running job
    this.nextJobId = 1;
    this.watchers = new Map();
    this.saveTimers = new Map();
    this.retryTimers = new Set();
    this.screenTimer = null;
    this.activityCache = null;
    this.shuttingDown = false;
    // Phase 4.5: messages FOR the VS Code extension (Code-with-me proposals). The extension picks
    // them up with a long request (GET /events); Kiritan never connects to VS Code by itself.
    this.editorEvents = [];
    this.editorEventSeq = 0;
    this.editorWaiters = new Set();
  }

  pushEditorEvent(type, data) {
    const event = { seq: ++this.editorEventSeq, type, data, at: Date.now() };
    this.editorEvents.push(event);
    const tooOld = Date.now() - 10 * 60 * 1000;
    while (this.editorEvents.length > 50 || (this.editorEvents[0] && this.editorEvents[0].at < tooOld)) this.editorEvents.shift();
    for (const wake of this.editorWaiters) wake();
    return event.seq;
  }

  /** Waits (up to timeoutMs) for editor events newer than `after`. after < 0 just returns the current position. */
  waitForEditorEvents(after, timeoutMs = 25000) {
    const newer = () => this.editorEvents.filter((e) => e.seq > after);
    if (after < 0 || newer().length || this.shuttingDown) return Promise.resolve({ seq: this.editorEventSeq, events: after < 0 ? [] : newer() });
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.editorWaiters.delete(done);
        resolve({ seq: this.editorEventSeq, events: newer() });
      };
      const timer = setTimeout(done, timeoutMs);
      this.editorWaiters.add(done);
    });
  }

  // ---------- Status ----------

  info(message, level = "dim") {
    this.emit("info", { message, level });
  }

  status() {
    return {
      mode: this.state.mode,
      reviewMode: this.state.reviewMode,
      model: this.activeModel(),
      everydayModel: this.config.everydayModel,
      seniorModel: this.config.seniorModel,
      seniorInstalled: this.hasModel(this.config.seniorModel),
      autoReview: this.state.autoReview,
      screenWatch: this.state.screenWatch,
      language: this.config.voiceLanguage,
      watching: this.config.watchFolders,
      characterName: this.config.characterName,
      busy: this.state.busy,
      waiting: this.queue.length,
      brain: this.brainStatus(),
    };
  }

  // ---------- Which brain answers: Groq (cloud) or Ollama (this laptop) ----------

  /** True when Groq can be asked right now. */
  cloudReady() {
    return Boolean(this.cloud) && !this.cloudState.disabledReason && Date.now() >= this.cloudState.pausedUntil;
  }

  brainStatus() {
    return {
      cloud: Boolean(this.cloud),
      ready: this.cloudReady(),
      model: this.cloud ? shortModel(this.config.cloud.model) : null,
      local: this.localAvailable ? this.config.everydayModel : null,
      pausedForSeconds: Math.max(0, Math.round((this.cloudState.pausedUntil - Date.now()) / 1000)),
      disabledReason: this.cloudState.disabledReason,
    };
  }

  /**
   * Decides where one job goes (providers/router.js + providers/policy.js). M1 Step 3: your code, project, terminal
   * and screen always stay on this laptop. Only a question you marked "general, no code" (optIn, for that one
   * question) that passes every content check may go to the cloud provider.
   */
  chooseBrain(kind, messages = [], { optIn = false, allowCloud = true } = {}) {
    return chooseRoute({
      kind,
      messages,
      optIn: optIn === true,
      allowCloud: allowCloud === true, // false: the window showed 💻 for this question (M1 Step 4)
      cloud: this.cloud ? (this.cloud.provider ?? "groq") : null,
      cloudPrivacy: this.cloud?.privacy ?? "unknown", // a client that doesn't declare its class is never used
      cloudReady: this.cloudReady(),
      cloudOff: Boolean(this.cloudState.disabledReason),
      local: this.ollama.provider,
      allowMayTrain: this.config.privacy?.mayTrainProviders === true,
    });
  }

  /**
   * M1 Step 3: where a question WOULD go, shown under the ask box BEFORE you send it, decided by the same rules
   * as sending. general: you marked it "general, no code". Returns { cloud, provider, privacy, reason, why, text }.
   */
  previewRoute(question, { general = false } = {}) {
    // Not marked general: a normal question attaches your open file and terminal, so say exactly that.
    const route = general === true
      ? this.chooseBrain(GENERAL_KIND, prompts.generalQuestionMessages({ question: String(question ?? "").trim() || "…", ctx: this.context(this.activeModel()) }), { optIn: true })
      : { ...this.chooseBrain("question", []), why: "no-opt-in" };
    return { ...describeDestination(route, { cloudLabel: this.cloud?.label ?? "the cloud provider", localAvailable: this.localAvailable }), general: general === true };
  }

  /**
   * After a Groq request failed (after its retries): switch it off (bad key, HTTP 402), pause it (rate limit), or open
   * the circuit (outage: 60 s, doubling up to 10 min, with free health checks meanwhile). M1 Step 4: providers/health.js.
   */
  cloudFailed(err) {
    const label = this.cloud?.label ?? "Groq";
    const outcome = recordFailure(this.cloudState, err, { label, options: this.healthOptions() });
    if (err.reason === "payment-required") {
      // $0 budget: a provider that asks for payment is never used again in this session.
      this.audit.record("provider.disabled", { provider: this.cloud?.provider ?? "groq", reason: "payment-required", status: 402 });
      this.info(`☁ ${this.cloudState.disabledReason}`, "warn");
    }
    if (outcome === "circuit-open") this.startCloudHealthChecks();
    if (outcome === "disabled") this.cloudMonitor?.stop(); // check 3: a waiting health check can't revive it
    // Usage (M1 Step 5): a request a known limit stopped before sending isn't a provider error.
    this.recordProviderUsage(this.cloud?.provider ?? "groq", err.notSent ? { notSent: true } : { error: err.reason });
    this.emitState();
  }

  healthOptions() {
    const r = this.config.reliability;
    return {
      circuitOpenSeconds: r.circuitOpenSeconds, circuitMaxOpenSeconds: r.circuitMaxOpenSeconds, maxPauseSeconds: 86400,
      checkSeconds: r.healthCheckSeconds, checkMaxSeconds: r.healthCheckMaxSeconds,
    };
  }

  /** While Groq's circuit is open: check the FREE model list (no chat tokens); the first success closes the circuit. */
  startCloudHealthChecks() {
    if (!this.cloud || this.shuttingDown) return;
    this.cloudMonitor ??= new HealthMonitor({
      options: this.healthOptions(),
      schedule: this.healthSchedule,
      check: async () => {
        try {
          const models = await this.cloud.listModels({ signal: AbortSignal.timeout(8000) });
          this.recordProviderUsage(this.cloud.provider ?? "groq", { healthCheck: true });
          return models.includes(this.config.cloud.model);
        } catch (err) {
          this.recordProviderUsage(this.cloud.provider ?? "groq", { healthCheck: true });
          if (err?.reason === "auth" || err?.reason === "payment-required") {
            recordFailure(this.cloudState, err, { label: this.cloud.label ?? "Groq", options: this.healthOptions() });
            this.cloudMonitor?.stop();
            this.emitState();
          }
          return false;
        }
      },
      onHealthy: () => {
        // Reachable is not "chat works": this ends the pause early at most once, and never resets the backoff.
        if (!healthCheckPassed(this.cloudState)) return;
        this.info(`☁ ${this.cloud.label ?? "Groq"} can be reached again (free model list); the next general question tries it once.`, "ok");
        this.emitState();
      },
    });
    // No checks once it's switched off, or once an early probe already failed (a check couldn't shorten the pause).
    if (!this.cloudState.disabledReason && !this.cloudState.earlyProbeUsed) this.cloudMonitor.start();
  }

  /** When Ollama wasn't running at start: check its FREE model list until it is, then your code can be answered again. */
  startOllamaHealthChecks() {
    if (this.shuttingDown) return;
    this.ollamaMonitor ??= new HealthMonitor({
      options: this.healthOptions(),
      schedule: this.healthSchedule,
      check: async () => {
        this.recordProviderUsage(this.ollama.provider, { healthCheck: true });
        this.state.installedModels = await this.ollama.listModels();
        return this.hasModel(this.config.everydayModel);
      },
      onHealthy: () => {
        this.localAvailable = true;
        this.info(`✓ Ollama is running now (${this.config.everydayModel}). Your code can be answered again.`, "ok");
        this.emitState();
      },
    });
    this.ollamaMonitor.start();
  }

  // ---------- Local usage per provider (M1 Step 5, providers/usage.js) ----------
  // logs/provider-usage.json: LOCAL ONLY, numbers and fixed labels only (no prompt, code, answer, error text or secret).

  readUsage() {
    try {
      return sanitizeStore(JSON.parse(fs.readFileSync(this.usageFile, "utf8")));
    } catch { /* not created yet */ }
    const store = emptyStore();
    // Carry today's Groq numbers over from the old file once, so the Today tab doesn't restart from 0 on upgrade day.
    try {
      const old = JSON.parse(fs.readFileSync(this.legacyUsageFile, "utf8"));
      if (old.day === localDay() && this.cloud) {
        const id = this.cloud.provider ?? "groq";
        recordUsage(store, { day: old.day, provider: id, limits: old.limits ?? null }); // creates today's Groq record
        const g = store.days[old.day][id];
        Object.assign(g, { requests: old.requests ?? 0, fallbacks: old.fallbacks ?? 0, retries: old.retries ?? 0, healthChecks: old.healthChecks ?? 0 });
        g.tokens.reportedPrompt = old.promptTokens ?? 0; // the old file only stored Groq's own (reported) numbers
        g.tokens.reportedCompletion = old.completionTokens ?? 0;
      }
    } catch { /* no old file */ }
    return sanitizeStore(store);
  }

  /** Records one usage event for one provider, saves it (local only) and updates the Today tab. */
  recordProviderUsage(provider, event) {
    const store = this.readUsage();
    try {
      recordUsage(store, { day: localDay(), provider, ...event });
      pruneDays(store);
      fs.mkdirSync(this.logDir, { recursive: true });
      fs.writeFileSync(this.usageFile, JSON.stringify(sanitizeStore(store)));
    } catch { /* never crash because of usage tracking */ }
    this.emit("provider-usage", this.usageSummary(store));
  }

  /** Today's usage for the Today tab: the local model, and the cloud provider when there is one. */
  usageSummary(store = this.readUsage()) {
    const day = localDay();
    const view = (p) => ({
      requests: p.requests, retries: p.retries, fallbacks: p.fallbacks, notSent: p.notSent, healthChecks: p.healthChecks,
      errors: p.errors,
      reportedTokens: p.tokens.reportedPrompt + p.tokens.reportedCompletion,
      estimatedTokens: p.tokens.estimatedPrompt + p.tokens.estimatedCompletion,
      reportedRequests: p.tokens.reportedRequests, estimatedRequests: p.tokens.estimatedRequests,
    });
    const cloudId = this.cloud?.provider ?? "groq";
    const g = providerDay(store, day, cloudId);
    const off = this.cloudState.disabledReason;
    return {
      local: { provider: this.ollama.provider, label: "Ollama", model: this.activeModel(), available: this.localAvailable, ...view(providerDay(store, day, this.ollama.provider)) },
      cloud: this.cloud ? {
        provider: cloudId, label: this.cloud.label ?? "Groq", model: shortModel(this.config.cloud.model), ...view(g),
        requestsLeftToday: g.limits?.requestsLeftToday ?? null, requestsPerDay: g.limits?.requestsPerDay ?? null,
        ready: this.cloudReady(), pausedForSeconds: this.brainStatus().pausedForSeconds,
        off: off ? (/HTTP 402/.test(off) ? "payment" : /key/.test(off) ? "key" : "model") : null,
      } : null,
    };
  }

  emitState() {
    this.emit("state", this.status());
  }

  rel(file) {
    return path.relative(this.root, file).split(path.sep).join("/");
  }

  hasModel(name) {
    const fullName = name.includes(":") ? name : `${name}:latest`;
    return this.state.installedModels.includes(fullName);
  }

  activeModel() {
    return this.state.mode === "senior" && this.hasModel(this.config.seniorModel)
      ? this.config.seniorModel
      : this.config.everydayModel;
  }

  keepAlive() {
    return `${this.config.keepModelLoadedMinutes}m`;
  }

  // ---------- Start and stop ----------

  async start({ watch = true, warmUp = true } = {}) {
    this.openAudit();
    if (this.providers.cloudProblem) this.info(`⚠ ${this.providers.cloudProblem}`, "warn"); // fail closed, said once
    try {
      await this.checkOllama();
    } catch (err) {
      this.localAvailable = false;
      // M1 Step 6 (the "nothing up" drill): before, with no Groq key this stopped the whole start, so file watching,
      // exercise tests and the sandbox self-test never ran. Now only the AI is missing; everything else starts.
      this.info(this.cloud
        ? `⚠ ${err.message} Until Ollama runs, only general questions you mark "no code" can be answered (by Groq). Everything with your code needs Ollama.`
        : `⚠ ${err.message} Until then there are no AI answers (your code never goes to the cloud), but the rest works: lesson runs, exercise tests, live comments, the secret scan, the audit log and the Commit coach's safety checks.`, "warn");
      this.startOllamaHealthChecks(); // M1 Step 4: notices when Ollama starts (free model list, backing off to 10 min)
    }
    if (this.cloud) await this.checkCloud();
    if (this.sql) this.checkDatabase(); // in the background: never slows down the start
    this.sandboxChecking = this.checkSandbox(); // in the background too; a run waits for it if it comes first
    if (watch) {
      this.rememberExistingFiles();
      this.startWatching();
    }
    if (this.config.screenWatch.enabledAtStart) this.setScreenWatch(true);
    this.emitState();
    this.emit("provider-usage", this.usageSummary());
    // M1 Step 3: your code always stays on this laptop now, so Ollama answers almost everything. It's loaded at start
    // even when Groq is set up (before Step 3 it wasn't, because Groq answered first). Groq only answers general
    // questions you mark "no code".
    if (warmUp && this.localAvailable) this.warmUp();
    // M1 Step 6: without Ollama, "ready" says which answers are possible, so the window doesn't promise a review.
    else if (this.cloud && !this.cloudState.disabledReason) this.emit("ready", this.localAvailable ? undefined : { ai: "general-only" });
    else if (!this.localAvailable) this.emit("ready", { ai: "none" }); // no AI right now, but everything else is ready
  }

  async checkOllama() {
    try {
      this.state.installedModels = await this.ollama.listModels();
    } catch {
      throw new Error(`Can't reach Ollama at ${this.config.ollamaUrl}. Start the Ollama app (or run: ollama serve), then try again.`);
    }
    if (!this.hasModel(this.config.everydayModel)) {
      throw new Error(`The model ${this.config.everydayModel} isn't installed. Install it with: ollama pull ${this.config.everydayModel}`);
    }
    this.info(`✓ Ollama is running. Everyday model: ${this.config.everydayModel}`, "ok");
    if (this.hasModel(this.config.seniorModel)) {
      this.info(`✓ Senior model ready: ${this.config.seniorModel}`, "ok");
    } else {
      this.info(`· Senior mode is optional. To add it: ollama pull ${this.config.seniorModel}`);
    }
  }

  /** Can Kiritan reach the test database? Success shows in the Today tab; only problems are announced. */
  async checkDatabase() {
    const result = await this.sql.ping().catch((err) => ({ ok: false, error: err.message }));
    this.dbStatus = result.ok
      ? { configured: true, ok: true, text: `${result.database} as ${result.user} (${result.version})` }
      : { configured: true, ok: false, text: result.error };
    this.emit("db-status", this.dbStatus);
    if (!result.ok) this.info(`🐘 SQL checks are off: ${result.error}`, "warn");
    else if (this.dbExamplePassword) {
      // A password printed in the README is a "default credential": a classic real-world security mistake.
      this.info("🐘 kiritan_checker uses the example password from the README. Change it: ALTER ROLE kiritan_checker PASSWORD '...'; in pgAdmin, then update mentor/.env.", "warn");
    }
    return this.dbStatus;
  }

  /**
   * M0 Step 5: the sandbox's self-test (14 checks: every forbidden action must be blocked, its own folder writable).
   * Passed → the Today tab says so (a seat belt, not a security boundary). Failed → it's announced and NOTHING is
   * run (lesson files, exercise tests, Kiritan's own code, Code-with-me tests) until it passes.
   */
  async checkSandbox() {
    if (this.t2?.copied) this.audit.record("sandbox.node-copied", { reason: this.t2.copied, program: this.t2.program });
    const result = await this.sandbox.selfTest();
    const tier = this.t2 ? "T1+T2" : "T1";
    this.sandboxStatus = result.ok
      ? { state: "ok", message: "self-test passed", node: result.node, tier }
      : { state: "unavailable", message: result.reason, tier };
    this.emit("sandbox-status", this.sandboxStatus);
    this.audit.record("sandbox.selftest", { ok: result.ok, tier, node: result.node ?? null, failed: (result.checks ?? []).filter((c) => !c.ok).map((c) => c.name) });
    if (!result.ok) this.info(`🔒 The sandbox is unavailable, so Kiritan won't run any code (lesson files, tests, her own suggestions): ${result.reason}`, "warn");
    return this.sandboxStatus;
  }

  /**
   * M0 Step 3: opens the audit log and checks the whole chain (detection, not prevention).
   * A failure is shown at startup, in the Today tab and by npm run audit:verify, never only in a log file.
   * After a failure, recording pauses and nothing is re-anchored until you run audit:reset with a reason.
   */
  openAudit() {
    this.auditStatus = this.config.audit.enabled
      ? this.audit.open()
      : { state: "off", message: "The audit log is switched off (config.json → audit.enabled)." };
    this.emit("audit-status", this.auditStatus);
    const s = this.auditStatus;
    if (s.state === "failed") this.info(`🛡 Audit check FAILED: ${s.message}. Recording is paused and nothing was re-anchored (see the Today tab).`, "warn");
    else if (s.state === "unverifiable") this.info(`🛡 The audit log can't be checked: ${s.message} (see the Today tab).`, "warn");
    else if (s.aclWarning) this.info(`🛡 ${s.aclWarning}`, "warn");
    this.audit.record("kiritan.started", { node: process.version, platform: process.platform });
    this.logPruning = this.pruneDailyLogs(); // in the background; shutdown waits for it
  }

  /**
   * M0 Step 7: daily review logs (logs/<YYYY-MM-DD>.md) older than logs.retentionDays (90) are deleted.
   * Each deletion is written to the audit log FIRST and only then done. If the audit log isn't recording
   * (a failed check), nothing is deleted: an unrecorded deletion is exactly what the audit is there to catch.
   * Returns the names it deleted.
   */
  async pruneDailyLogs(now = new Date()) {
    const days = this.config.logs.retentionDays;
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
    let names = [];
    try { names = fs.readdirSync(this.logDir).filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)); } catch { return []; }
    const deleted = [];
    for (const name of names.sort()) {
      const [y, m, d] = name.slice(0, 10).split("-").map(Number);
      if (new Date(y, m - 1, d) >= cutoff) continue;
      const record = await this.audit.record("retention.log-pruned", { file: name, olderThanDays: days });
      if (!record) break; // not recorded → not deleted (fail closed)
      try {
        fs.rmSync(path.join(this.logDir, name), { force: true });
        deleted.push(name);
      } catch (err) {
        this.info(`· Couldn't delete the old log ${name}: ${err.message}`, "warn");
      }
    }
    return deleted;
  }

  // Checks the Groq key and model once at start (a quick, free model list request).
  async checkCloud() {
    const model = this.config.cloud.model;
    const backup = this.localAvailable ? this.config.everydayModel : "none";
    this.recordProviderUsage(this.cloud.provider ?? "groq", { healthCheck: true }); // the free model list is a request too
    try {
      const models = await this.cloud.listModels({ signal: AbortSignal.timeout(8000) });
      if (!models.includes(model)) {
        this.cloudState.disabledReason = `Groq doesn't offer ${model} anymore. Set cloud.model in config.json (run the benchmark to pick one).`;
        this.info(`⚠ ${this.cloudState.disabledReason} Using ${backup} for now.`, "warn");
        return;
      }
      this.info(`☁ Groq (${shortModel(model)}) is ready for general questions you mark "no code". Your code, files, terminal and screen always stay on this laptop (${backup}).`, "ok");
    } catch (err) {
      if (!(err instanceof CloudError) && err?.name !== "TimeoutError") throw err;
      // M1 Step 4: the same rules as a failed request (switched off / paused / circuit open with free health checks).
      const failure = err instanceof CloudError ? err : new CloudError("timed out", { reason: "timeout" });
      const outcome = recordFailure(this.cloudState, failure, { label: this.cloud.label ?? "Groq", options: this.healthOptions() });
      if (failure.reason === "payment-required") this.audit.record("provider.disabled", { provider: this.cloud.provider ?? "groq", reason: "payment-required", status: 402 });
      if (outcome === "circuit-open") this.startCloudHealthChecks();
      this.info(`⚠ ${this.cloudState.disabledReason ?? `${describeCloudError(failure)}. I'll check again in a minute.`} Using ${backup} for now.`, "warn");
    }
  }

  // Load the everyday model now, so your first review isn't slow.
  async warmUp() {
    this.info(`· Loading ${this.config.everydayModel} into memory. The first time takes about a minute...`);
    try {
      await this.useOnlyThisModel(this.config.everydayModel);
      await this.ollama.load(this.config.everydayModel, this.keepAlive());
      if (!this.state.busy) this.emit("ready");
    } catch (err) {
      this.emit("job-error", { message: friendlyError(err) });
    }
  }

  async shutdown() {
    this.shuttingDown = true;
    this.cloudMonitor?.stop();
    this.ollamaMonitor?.stop();
    for (const wake of this.editorWaiters) wake(); // let VS Code's waiting request finish
    this.cancelEverything();
    clearInterval(this.screenTimer);
    clearInterval(this.connectionTimer);
    for (const timer of [...this.saveTimers.values(), ...this.retryTimers]) clearTimeout(timer);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    forgetKnownSecrets(this.knownSecrets);
    // Sandboxed processes end (Stop cancelled their jobs) before their folders are deleted: on Windows a folder
    // can't be deleted while a process still uses it.
    await Promise.race([Promise.allSettled([this.sandboxChecking, this.sandbox.idle(), this.logPruning]), new Promise((r) => setTimeout(r, 5000).unref())]);
    this.audit.record("kiritan.stopped", {});
    await this.audit.flush(); // every queued record is on disk before Kiritan exits
    // Free your GPU right away instead of waiting for the model to time out.
    if (this.state.loadedModel) {
      await Promise.race([this.ollama.unload(this.state.loadedModel).catch(() => {}), wait(1500)]);
    }
  }

  // ---------- Settings you can change while it runs ----------

  toggleMode() {
    if (this.state.mode === "everyday") {
      if (!this.hasModel(this.config.seniorModel) && !this.cloud) {
        this.info(`Senior mode needs ${this.config.seniorModel}. Install it with: ollama pull ${this.config.seniorModel}`, "warn");
        return this.status();
      }
      this.state.mode = "senior";
      // M1 Step 3: your code is always answered on this laptop; Groq only takes general questions marked "no code".
      const groq = this.cloud ? ` General "no code" questions make Groq (${shortModel(this.config.cloud.model)}) think harder.` : "";
      this.info(this.hasModel(this.config.seniorModel)
        ? `★ Senior mode (${this.config.seniorModel} on this laptop): slower, but thinks harder. Close big apps for best speed.${groq}`
        : `★ Senior mode: your code is still answered by ${this.config.everydayModel} on this laptop (for deeper local reviews: ollama pull ${this.config.seniorModel}).${groq}`, "ok");
    } else {
      this.state.mode = "everyday";
      this.info(`● Everyday mode (${this.config.everydayModel} on this laptop${this.cloud ? `; Groq only for general questions you mark "no code"` : ""}): fast feedback.`, "ok");
    }
    this.emitState();
    return this.status();
  }

  setReviewMode(mode) {
    this.state.reviewMode = mode === "engineering" ? "engineering" : "learning";
    this.info(this.state.reviewMode === "engineering"
      ? "🛠 Engineering Review Mode: full A–F reviews with complete improved code."
      : "📘 Learning Mode: hints first, so you write the solution yourself.", "ok");
    this.emitState();
    return this.status();
  }

  setAutoReview(on) {
    this.state.autoReview = Boolean(on);
    this.info(`· Auto-review is ${this.state.autoReview ? "on" : "paused"}.`);
    this.emitState();
    return this.status();
  }

  setLanguage(language) {
    this.config.voiceLanguage = language === "japanese" ? "japanese" : "english";
    this.info(`· Voice language: ${this.config.voiceLanguage}.`);
    this.emitState();
    return this.status();
  }

  setScreenWatch(on) {
    clearInterval(this.screenTimer);
    this.screenTimer = null;
    this.state.screenWatch = false;
    if (on) {
      this.state.screenWatch = true;
      this.state.lastScreenHash = null;
      this.state.lastErrorSignature = null;
      const seconds = this.config.screenWatch.everySeconds;
      this.screenTimer = setInterval(() => this.watchScreenTick(), seconds * 1000);
      this.info(`· Screen watch is on. I'll read your screen every ${seconds}s, only while your editor or terminal is in front.`, "ok");
    } else {
      this.info("· Screen watch is off.");
    }
    this.emitState();
    return this.status();
  }

  // ---------- Things you can ask for (each returns a promise that finishes with { id, status }) ----------

  /**
   * general: true only when YOU marked this one question "general, no code" (M1 Step 3). Then nothing is attached,
   * and it may go to the cloud provider if it passes every content check. Otherwise it stays on this laptop.
   */
  // allowCloud (M1 Step 4): false when the window SHOWED 💻 for this question; it then stays local even if the cloud
  // becomes available before it's sent. (Callers without a preview, like tests, keep the default.)
  ask(question, { general = false, allowCloud = true } = {}) {
    const text = String(question ?? "").trim();
    if (!text) return Promise.resolve({ id: null, status: "rejected" });
    return this.enqueue({ type: "ask", question: text, general: general === true, allowCloud: allowCloud === true });
  }

  // M2 Step 3: the content is resolved when the review RUNS (WorkContext): the validated editor (unsaved changes
  // included) or the file on disk inside CODE_HERO. A caller can't hand in a copy of its own.
  reviewFile(file, { reviewMode, auto = false, focus } = {}) {
    return this.enqueue({ type: "review", file, reviewMode, auto, focus });
  }

  reviewLast({ reviewMode } = {}) {
    // The active window's code file (unsaved changes included), else the file saved this session (D1). Never a guess.
    const file = this.currentFile({ codeOnly: true });
    if (!file) {
      this.info("· Open a file in VS Code, or save one in lessons/ or projects/, first.", "warn");
      return Promise.resolve({ id: null, status: "rejected" });
    }
    return this.reviewFile(file, { reviewMode });
  }

  /** A full Engineering review, available in any mode, any time. */
  fullReview() {
    return this.reviewLast({ reviewMode: "engineering" });
  }

  lookAtScreen({ countdown = 0 } = {}) {
    return this.enqueue({ type: "screenshot", countdown });
  }

  /** Stops the running job right away and clears everything waiting. */
  stop() {
    const { running, cleared } = this.cancelEverything();
    const stopped = running || cleared > 0;
    this.info(stopped ? "⏹ Stopped." : "· Nothing to stop.", stopped ? "warn" : "dim");
    this.emit("stopped", { running, cleared });
    return stopped;
  }

  cancelEverything() {
    const waiting = this.queue.splice(0);
    for (const job of waiting) job.finish("cancelled");
    const running = Boolean(this.current);
    if (this.current) this.current.controller.abort();
    return { running, cleared: waiting.length };
  }

  // ---------- The job queue ----------
  // Your requests (questions, reviews you ask for, Look) are never dropped: they wait in order.
  // Automatic jobs (review on save, screen watch) wait behind them, and a newer automatic job
  // for the same file replaces the older one, so nothing piles up.

  enqueue(job) {
    job.id = this.nextJobId++;
    job.auto = Boolean(job.auto);
    let resolveDone;
    job.done = new Promise((resolve) => { resolveDone = resolve; });
    job.finish = (status) => resolveDone({ id: job.id, status });

    if (job.auto) {
      const twin = this.queue.findIndex((w) => w.auto && w.type === job.type && (w.file ?? null) === (job.file ?? null));
      if (twin !== -1) {
        this.queue[twin].finish("replaced");
        this.queue[twin] = job;
        this.pump();
        return job.done;
      }
      this.queue.push(job);
    } else {
      const waitingRequests = this.queue.filter((w) => !w.auto).length;
      if (waitingRequests >= MAX_WAITING_REQUESTS) {
        this.emit("job-error", { message: `${MAX_WAITING_REQUESTS} requests are already waiting. Give me a moment, or press Stop to clear them.` });
        job.finish("rejected");
        return job.done;
      }
      const firstAuto = this.queue.findIndex((w) => w.auto);
      if (firstAuto === -1) this.queue.push(job);
      else this.queue.splice(firstAuto, 0, job);
    }

    if (this.current) {
      const position = this.queue.indexOf(job) + 1;
      this.emit("queued", { id: job.id, type: job.type, auto: job.auto, position, waiting: this.queue.length });
      if (!job.auto) this.info(`· Got it. That's next in line (number ${position}).`);
    }
    this.pump();
    return job.done;
  }

  async pump() {
    if (this.current || this.queue.length === 0 || this.shuttingDown) return;
    const job = this.queue.shift();
    const controller = new AbortController();
    this.current = { job, controller };
    this.state.busy = true;
    let status = "done";
    try {
      await this.runJob(job, controller.signal);
      if (controller.signal.aborted) status = "cancelled";
    } catch (err) {
      if (controller.signal.aborted || ai.isAbortError(err)) {
        status = "cancelled";
      } else {
        status = "error";
        this.emit("job-error", { message: friendlyError(err) });
      }
    } finally {
      if (status === "cancelled") this.emit("job-cancelled", { id: job.id, type: job.type });
      this.current = null;
      this.state.busy = false;
      job.finish(status);
      this.pump();
    }
  }

  runJob(job, signal) {
    switch (job.type) {
      case "task": return job.run(signal); // work from the Teacher (teaching.js), queued and stoppable like any job
      case "review": return this.runReview(job, signal);
      case "ask": return this.runQuestion(job, signal);
      case "screenshot": return this.runScreenshot(job.countdown ?? 0, signal);
      case "watch": return this.runWatchExplain(job, signal);
      case "explain": return this.runExplain(job, signal);
      case "terminal": return this.runTerminalExplain(job, signal);
      case "guided": return this.runGuided(job, signal);
      case "problem": return this.runProblem(job, signal);
      default: throw new Error(`Unknown job type: ${job.type}`);
    }
  }

  // ---------- VS Code (Phase 2) ----------
  // The extension sends what you're working on through the bridge (bridge.js).
  // Nothing here calls the AI by itself, except explaining a FAILED terminal command.

  // M2 Step 1: thin wrappers around WorkContext (the only copy of this state).
  /** The active window's live editor, or null. */
  get editor() {
    return this.workContext.activeEditor();
  }

  /** True while the window whose context counts is connected (the legacy extension, or the active protocol-2 window). */
  get editorConnected() {
    return this.workContext.isConnected();
  }

  // Compatibility for code and tests written before M2: true = a sign of life from the current window, false = silence.
  set editorConnected(value) {
    this.workContext.simulateConnection(value);
    this.afterContextChange(null);
  }

  /** The newest terminal run from any window (display and older callers only; context uses eligibleTerminalRun). */
  get lastTerminal() {
    return this.workContext.latestTerminalRun();
  }

  // What the window shows depends on the active editor: if it changed, tell the window. Also announce connection changes.
  contextKey() {
    const e = this.workContext.activeEditor();
    return `${this.workContext.editorState().state}|${e ? `${e.file}|${e.updatedAt}` : ""}`;
  }

  afterContextChange(before, agent = "editor") {
    if (before !== null && before !== this.contextKey()) this.emit("editor", this.editorSummary(true));
    const connected = this.workContext.isConnected();
    if (connected === this.editorWasConnected) return;
    this.editorWasConnected = connected;
    this.emit("editor-connection", connected ? { connected: true, agent } : { connected: false });
    this.info(connected ? "🔗 VS Code connected." : "· VS Code disconnected.", connected ? "ok" : undefined);
  }

  /**
   * Called by the bridge on every request (a sign of life). sessionId: the X-Kiritan-Session header of a protocol-2
   * window, or null for the old extension. A malformed session id throws (the bridge answers 400).
   * heartbeat: false for the state messages (/context, /focus, /terminal): there, only a message that passes every
   * check counts as a sign of life, so a rejected message changes nothing at all.
   */
  noteEditorSeen(agent = "editor", sessionId = null, { heartbeat = true } = {}) {
    const before = this.contextKey();
    if (heartbeat) this.workContext.heartbeat(sessionId);
    this.afterContextChange(before, agent);
    if (!this.connectionTimer) {
      this.connectionTimer = setInterval(() => this.sweepEditors(), 2000);
      this.connectionTimer.unref?.();
    }
  }

  /** Windows silent for longer than vscode.disconnectAfterSeconds are disconnected (their editor is no longer used). */
  sweepEditors() {
    const before = this.contextKey();
    this.workContext.sweep();
    this.afterContextChange(before);
  }

  /**
   * POST /context: the old extension's context, or a protocol-2 window's live / unshared / none state.
   * Returns { applied, reason }. Throws ContextMessageError (status 400) for a malformed message: nothing changes.
   */
  setEditorContext(raw, { session = null } = {}) {
    const before = this.contextKey();
    const result = this.workContext.receiveContext(raw, { headerSession: session });
    this.afterContextChange(before);
    return result;
  }

  /** POST /focus (protocol 2): a window gained or lost focus. Returns { applied, reason, activeChanged }. */
  receiveFocus(raw, { session = null } = {}) {
    const before = this.contextKey();
    const result = this.workContext.receiveFocus(raw, { headerSession: session });
    this.afterContextChange(before);
    return result;
  }

  editorSummary(withContent = false) {
    const e = this.editor;
    if (!e) return { connected: this.editorConnected, file: null, state: this.workContext.editorState().state };
    return {
      state: "live",
      connected: this.editorConnected,
      file: this.label(e.file),
      language: e.language,
      dirty: e.dirty,
      cursor: e.cursor,
      selection: e.selection ? { startLine: e.selection.startLine, endLine: e.selection.endLine } : null,
      problems: e.diagnostics,
      content: withContent ? e.content : undefined,
      editorName: e.editorName,
      analysis: e.analysis ? { concepts: e.analysis.concepts, mistakes: e.analysis.mistakes } : null,
    };
  }

  /**
   * The file open in the active VS Code window, while that window is connected and the file is live (M2 Step 1:
   * no more 30-minute guess; a closed or silent window's editor is never used).
   */
  activeEditor() {
    return this.workContext.activeEditor();
  }

  /** Same, but only if it's a code file Kiritan can review. */
  editorCodeFile() {
    const e = this.activeEditor();
    return e && this.config.fileTypes.includes(path.extname(e.file).toLowerCase()) ? e : null;
  }

  isInsideRoot(file) {
    const rel = path.relative(this.root, file);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  /** A short, readable name: "lessons/01/hello.js" inside CODE_HERO, "folder/file.js" outside. */
  label(file) {
    if (this.isInsideRoot(file)) return this.rel(file);
    return [path.basename(path.dirname(file)), path.basename(file)].join("/");
  }

  // ---------- M2 Step 3: context comes from WorkContext.assemble (the one place that decides) ----------

  /** Reads a file from disk, only inside CODE_HERO (what WorkContext may read; anything else comes from VS Code). */
  readOwnFile(file) {
    if (!this.isInsideRoot(file)) throw new Error("Kiritan only reads files inside CODE_HERO, or files you have open in VS Code.");
    return fs.readFileSync(file, "utf8");
  }

  /** What a lesson check depends on besides the code itself: part of the check cache's key. */
  checkSettings() {
    const v = this.config.verify;
    return { runLessonFiles: v.runLessonFiles, timeoutSeconds: v.timeoutSeconds, nodePath: v.nodePath ?? null, sandbox: this.sandboxStatus?.state ?? "unchecked", tier: this.sandboxStatus?.tier ?? null };
  }

  /** The context for one AI task (WorkContext.assemble), with this app's reader and check settings. */
  contextFor(task, options = {}) {
    return this.workContext.assemble(task, { read: (f) => this.readOwnFile(f), checkSettings: this.checkSettings(), ...options });
  }

  /** The file a task works on when it names none: the active window's code file, else the one saved this session (D1). */
  currentFile({ codeOnly = true } = {}) {
    return this.workContext.pickFile(["editor", "saved"], { codeTypes: codeOnly ? this.config.fileTypes : null, read: (f) => this.readOwnFile(f) }).file?.file ?? null;
  }

  /** The answer room a normal (not engineering) request keeps for this model (its num_predict). */
  answerTokensFor(model) {
    return model === this.config.seniorModel ? 2000 : 500;
  }

  /**
   * The file a failed run's error points to ("hello.js:6"), only inside that run's workspace (WorkContext's "error"
   * source), with its validated content. Returns { file, content, line } or null.
   */
  errorFileFor(run) {
    const pointer = this.fileFromOutput(run.output, run.cwd);
    if (!pointer) return null;
    const picked = this.workContext.pickFile(["error"], { errorFile: pointer.file, run, read: (f) => this.readOwnFile(f) }).file;
    return picked && typeof picked.content === "string" ? { file: picked.file, content: picked.content, line: pointer.line } : null;
  }

  /** The characters of a prompt (its fixed parts, for the budget). */
  promptChars(messages) {
    return messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
  }

  /**
   * The check's facts, fitted into the room the assembler kept for them, in priority order: parts[0] is the check's
   * own result (its first line, the syntax result, plus the END of the output, where errors are), then each further
   * part (tests, the code reader) as far as it fits. Every cut is recorded in the bundle, never silent.
   */
  fitEvidence(parts, bundle) {
    let room = bundle.room.evidence;
    const out = [];
    const names = ["evidence", "tests", "analysis"];
    for (const [i, text] of parts.entries()) {
      if (!text) continue;
      const source = names[i] ?? `facts${i}`;
      if (text.length + 1 <= room) {
        out.push(text);
        room -= text.length + 1;
        continue;
      }
      if (i === 0) {
        const firstLine = text.split("\n")[0].slice(0, 300);
        const rest = clipText(text.slice(firstLine.length), Math.max(0, room - firstLine.length - 1), { keep: "end" });
        out.push(`${firstLine}\n${rest.text}`);
        bundle.truncated.push({ source, originalChars: text.length, includedChars: firstLine.length + 1 + rest.includedChars, detail: "the first line and the end of the output are kept" });
        room = 0;
      } else {
        const clip = clipText(text, Math.max(0, room - 1));
        if (clip.text) out.push(clip.text);
        bundle.truncated.push({ source, originalChars: text.length, includedChars: clip.includedChars, detail: clip.text ? "the start is kept" : "no room left: not sent" });
        room = Math.max(0, room - clip.includedChars - 1);
      }
    }
    return out.join("\n");
  }

  /**
   * A file's current content, the way WorkContext resolves it: the active window's validated editor content, or the
   * file on disk inside CODE_HERO. (M2 Step 3: a VS Code command's own copy of the content is never used.)
   */
  codeFor(file) {
    const r = this.workContext.resolveFile(file, { read: (f) => this.readOwnFile(f) });
    if (typeof r.content === "string") return r.content;
    if (r.reason === "outside CODE_HERO and not the active VS Code file") throw new Error("Kiritan only reads files inside CODE_HERO, or files you have open in VS Code.");
    if (r.file && !this.isInsideRoot(r.file)) throw new Error(`Kiritan only reads files inside CODE_HERO, or files you have open in VS Code (and this one is ${r.reason}).`);
    throw new Error(`Kiritan can't use ${this.label(r.file ?? String(file))}: ${r.reason}.`);
  }

  /** A command from VS Code: ask, explain, review, full-review or guided-session. */
  handleEditorCommand(raw = {}) {
    const command = String(raw.command ?? "");
    // M2 Step 1 (P5): a command's file is checked like an editor context: absolute, and never a secret file.
    let file = null;
    if (typeof raw.file === "string" && raw.file) {
      try { file = validateFilePath(raw.file); } catch (err) { return { ok: false, error: err.message }; }
    } else {
      file = this.activeEditor()?.file ?? null;
    }
    // M2 Step 3: a command's own copy of the file (raw.content) is never used: it isn't validated like protocol-2
    // context. The content comes from the active window's validated editor, or from disk inside CODE_HERO.
    // (Commands still name the file, and the teach/explain commands send the code you selected: that IS the request.)
    const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
    const needsReadableFile = () => {
      if (!file) return "Open a file in VS Code first.";
      const r = this.workContext.resolveFile(file, { read: (f) => this.readOwnFile(f) });
      if (r.content === null && !this.isInsideRoot(file)) {
        return "Kiritan needs the file's content for files outside CODE_HERO: make it the active file in VS Code, so its shared content can be used.";
      }
      if (r.content === null) return `Kiritan can't use that file: ${r.reason}.`;
      return null;
    };

    switch (command) {
      case "ask": {
        const question = text(raw.question, 2000);
        if (!question) return { ok: false, error: "The question is empty." };
        this.enqueue({ type: "ask", question, selection: normalizeSelection(raw.selection) });
        return { ok: true };
      }
      case "explain": {
        const code = text(raw.code, 8000);
        if (!code) return { ok: false, error: "There's no code to explain." };
        this.enqueue({ type: "explain", file, code, name: text(raw.name, 120), startLine: Number.isInteger(raw.startLine) ? raw.startLine : 1 });
        return { ok: true };
      }
      case "review":
      case "full-review": {
        const problem = needsReadableFile();
        if (problem) return { ok: false, error: problem };
        this.reviewFile(file, { reviewMode: command === "full-review" ? "engineering" : undefined });
        return { ok: true };
      }
      case "guided-session": {
        const goal = text(raw.goal, 500);
        if (!goal) return { ok: false, error: "Tell Kiritan what you want to build or practice." };
        // Phase 3: a real, step-by-step Pair session (the old one-shot answer stays as a fallback).
        if (this.teacher) this.teacher.startPair(goal, { file });
        else this.enqueue({ type: "guided", goal, file });
        return { ok: true };
      }
      case "teach": {
        const code = text(raw.code, 8000);
        if (!this.teacher) return { ok: false, error: "Teaching isn't available in this version." };
        const started = this.teacher.teachFromCode(code, { file, question: text(raw.question, 300) });
        return started ? { ok: true } : { ok: false, error: "I couldn't find a concept I can teach in that code yet." };
      }
      // Phase 4.5: Code with me
      case "fix":
      case "write":
      case "write-tests": {
        if (!this.coworker) return { ok: false, error: "Code with me isn't available in this version." };
        const problem = needsReadableFile();
        if (problem) return { ok: false, error: problem };
        return this.coworker.request({
          kind: command === "write-tests" ? "tests" : command, file,
          instruction: text(raw.instruction, 1000), force: raw.force === true, source: "vscode",
        });
      }
      case "code-gate":
        return this.coworker ? this.coworker.answerGate(raw.answer === "write" ? "write" : "hint") : { ok: false, error: "Not available." };
      // Phase 4.6: plan a project, and the Git coach
      case "plan":
        return this.planner ? this.planner.plan(text(raw.goal, 600)) : { ok: false, error: "The planner isn't available in this version." };
      case "git-coach":
        return this.gitCoach ? this.gitCoach.check() : { ok: false, error: "The Git coach isn't available in this version." };
      default:
        return { ok: false, error: `Unknown command: ${command || "(none)"}` };
    }
  }

  /** The 💡 Explain button in the window: explain VS Code's first problem in the open file. */
  explainCurrentProblem() {
    const e = this.activeEditor();
    const problem = e?.diagnostics.find((d) => d.severity === "error") ?? e?.diagnostics[0];
    if (!problem) {
      this.info("· VS Code isn't showing any problems right now.");
      return Promise.resolve({ id: null, status: "rejected" });
    }
    return this.enqueue({ type: "problem", file: e.file, problem }); // the content is assembled when it runs
  }

  /** A coding command finished in VS Code's terminal. Only a FAILED one with a real error gets explained. */
  // M2 Step 1: the run is validated and tagged with its window and workspace by WorkContext (protocol 2: by seq too).
  // Returns { applied, reason }. A malformed protocol-2 message throws (the bridge answers 400).
  handleTerminalRun(raw = {}, { session = null } = {}) {
    const result = this.workContext.addTerminalRun(raw, { headerSession: session });
    if (!result.applied) return result;
    const { run } = result;
    this.emit("terminal", { commandLine: run.commandLine, exitCode: run.exitCode });
    if (run.exitCode === 0 || !this.config.vscode.explainTerminalErrors) return result;
    // M2 Step 3 (D2): only a run Kiritan may attach is explained: the active window's, inside its own workspace.
    if (!this.workContext.isEligibleRun(run)) return result;
    const found = findErrors(run.output.split(/\r?\n/));
    if (!found) return result;
    const recentlyExplained = found.signature === this.state.lastTerminalSignature && Date.now() - this.state.lastTerminalAt < 10 * 60 * 1000;
    if (recentlyExplained) return result; // the same error again: I already explained it
    this.state.lastTerminalSignature = found.signature;
    this.state.lastTerminalAt = Date.now();
    if (!this.state.autoReview) {
      this.info(`· \`${run.commandLine}\` failed. Auto-explain is paused (ask me about it any time).`);
      return result;
    }
    this.enqueue({ type: "terminal", auto: true, run, errorText: found.text });
    return result;
  }

  // Real facts from VS Code for the AI and the fact-checker.

  // M2 Step 1 (D2): only a FAILED run from the active window's workspace, at most 10 minutes old (WorkContext).
  terminalFacts() {
    const t = this.workContext.eligibleTerminalRun();
    if (!t) return "";
    return `My last terminal command: \`${t.commandLine}\` (exit code ${t.exitCode ?? "unknown"}). Its real output:\n${t.output.slice(-1500) || "(no output)"}`;
  }

  // Finds the file an error points at, like "hello.js:6" in Node's output.
  // Node mentions the file more than once (full path, then "(hello.js:6:1)"), so try each mention.
  fileFromOutput(output, cwd) {
    for (const match of String(output).matchAll(/((?:[A-Za-z]:)?[\w.\\/ -]*?[\w.-]+\.(?:m?js|cjs|ts|py|php)):(\d+)/g)) {
      const name = match[1].trim();
      const candidate = path.isAbsolute(name) ? name : path.resolve(cwd || this.root, name);
      if (!fs.existsSync(candidate)) continue;
      if (!this.isInsideRoot(candidate) && this.activeEditor()?.file !== candidate) continue;
      return { file: candidate, line: Number(match[2]) };
    }
    return null;
  }

  // ---------- Watching your files ----------

  isWatchedFile(file) {
    const parts = path.relative(this.root, file).split(path.sep);
    if (parts.some((part) => IGNORED_FOLDERS.has(part))) return false;
    return this.config.fileTypes.includes(path.extname(file).toLowerCase());
  }

  listWatchedFiles() {
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORED_FOLDERS.has(entry.name)) walk(full);
        } else if (this.isWatchedFile(full)) {
          files.push(full);
        }
      }
    };
    for (const folder of this.config.watchFolders) {
      const dir = path.join(this.root, folder);
      if (fs.existsSync(dir)) walk(dir);
    }
    return files;
  }

  // Remember what every file looks like now, so we only review files you change.
  rememberExistingFiles() {
    for (const file of this.listWatchedFiles()) {
      try {
        this.state.fileHashes.set(file, hashOf(fs.readFileSync(file, "utf8")));
      } catch {
        // A file we can't read right now will be read when you save it.
      }
    }
  }

  startWatching() {
    for (const folder of this.config.watchFolders) this.watchFolder(folder, { create: true });
    this.info(`✓ Watching: ${this.config.watchFolders.join(", ")}`, "ok");
  }

  watchFolder(folder, { create = false } = {}) {
    const dir = path.join(this.root, folder);
    if (this.shuttingDown) return;
    if (!fs.existsSync(dir)) {
      if (!create) return this.retryWatch(folder, 30000);
      fs.mkdirSync(dir, { recursive: true });
    }
    try {
      const watcher = fs.watch(dir, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const file = path.join(dir, filename.toString());
        if (!this.isWatchedFile(file)) return;
        // Editors often write a file several times per save. Wait until it settles.
        clearTimeout(this.saveTimers.get(file));
        this.saveTimers.set(file, setTimeout(() => {
          this.saveTimers.delete(file);
          this.onFileSaved(file);
        }, this.config.waitAfterSaveSeconds * 1000));
      });
      // Without this, deleting or renaming a watched folder would crash the whole app.
      watcher.on("error", (err) => {
        watcher.close();
        this.watchers.delete(folder);
        this.info(`⚠ Stopped watching ${folder} (${err.code ?? err.message}). I'll try again soon.`, "warn");
        this.retryWatch(folder, 5000);
      });
      this.watchers.set(folder, watcher);
    } catch (err) {
      this.info(`⚠ Can't watch ${folder}: ${err.message}`, "warn");
      this.retryWatch(folder, 30000);
    }
  }

  retryWatch(folder, ms) {
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      this.watchFolder(folder);
    }, ms);
    timer.unref?.();
    this.retryTimers.add(timer);
  }

  onFileSaved(file) {
    let code;
    try {
      if (fs.statSync(file).size > this.config.maxFileKB * 1024) {
        this.info(`· ${this.rel(file)} is bigger than ${this.config.maxFileKB} KB, so I skipped it.`);
        return;
      }
      code = fs.readFileSync(file, "utf8");
    } catch {
      this.workContext.noteDeleted(file); // deleted or renamed: no longer the D1 file (a locked file stays)
      return; // The file was deleted or is locked.
    }

    const hash = hashOf(code);
    if (this.state.fileHashes.get(file) === hash) return; // Nothing really changed.
    this.state.fileHashes.set(file, hash);
    this.workContext.noteSaved(file); // D1: the last file saved this session (lessons/ or projects/ only)
    this.emit("file-saved", { file, hash }); // the Teacher counts this as an attempt

    if (!this.state.autoReview) {
      this.info(`· Saved ${this.rel(file)}. Auto-review is paused.`);
      return;
    }
    if (!hasRealCode(code, path.extname(file))) {
      this.info(`· Saved ${this.rel(file)}, but it only has comments so far. Write some code!`);
      return;
    }
    this.reviewFile(file, { auto: true });
  }

  // ---------- Running jobs ----------

  context(model) {
    const level = this.currentLevel();
    return {
      level,
      stage: Math.max(1, Number(level.match(/(\d+)/)?.[1] ?? 1)), // "beginner, 0–1 ..." → Stage 1
      senior: model === this.config.seniorModel,
      characterName: this.config.characterName,
      voiceLanguage: this.config.voiceLanguage,
    };
  }

  // Facts about the code itself: concepts used and beginner mistakes (acorn, no AI).
  analysisFor(file, code) {
    if (!/JavaScript/.test(LANGUAGES[path.extname(file).toLowerCase()] ?? "")) return null;
    return analyzeCode(code);
  }

  // Runs the exercise's tests when this file has them. Tests are the strongest evidence there is.
  async testsFor(file, code, signal) {
    const exercise = findExercise(file);
    if (!exercise) return null;
    const result = await runExerciseTests(exercise, { content: code, signal, sandbox: this.sandbox });
    this.audit.record("code.run", { what: "exercise tests", file: this.label(file), sandboxed: Boolean(result.sandboxed), ran: result.ran, passed: result.passed ?? 0, total: result.total ?? 0, denials: result.denials ?? [] });
    return { exercise, result };
  }

  /** 🧪 Run tests: runs the open (or last) file's exercise tests. No AI. */
  runTests() {
    const file = this.currentFile({ codeOnly: true }); // the active code file, else D1 (M2 Step 3: one rule for all)
    if (!file || !findExercise(file)) {
      this.info("· This file doesn't have exercise tests (yet).", "warn");
      return Promise.resolve({ id: null, status: "rejected" });
    }
    return this.enqueue({
      type: "task",
      run: async (signal) => {
        this.emit("checking", { file: this.label(file) });
        const code = this.codeFor(file); // always run fresh (C3): tests never use a cached result
        const tests = await this.testsFor(file, code, signal);
        this.emitTests(file, tests);
        const r = tests.result;
        this.info(r.ran ? `🧪 ${r.passed}/${r.total} tests passing.` : `🧪 ${r.error}`, r.ran && !r.failed ? "ok" : "warn");
      },
    });
  }

  emitTests(file, tests) {
    if (!tests) return;
    const { exercise, result } = tests;
    this.emit("tests", { file: this.label(file), path: file, exerciseId: exercise.meta.id, title: exercise.meta.title, result });
    this.recordEvent({
      kind: "tests",
      title: `Tests: ${exercise.meta.title}`,
      file: this.label(file),
      exerciseId: exercise.meta.id,
      passed: result.passed,
      total: result.total,
      say: result.ran ? `${result.passed} of ${result.total} tests passing` : result.error,
    }, { emit: false });
  }

  // Runs the real checks on a file. The result is announced by talkToAI right after "job-start",
  // so the window shows it as part of the answer (announcing it earlier got it hidden: Phase 1 e2e bug).
  async checkFile(file, signal, content = null) {
    this.emit("checking", { file: this.label(file) });
    let evidence;
    try {
      evidence = await this.deps.verifyFile(file, {
        root: this.root,
        runLessonFiles: this.config.verify.runLessonFiles,
        timeoutMs: this.config.verify.timeoutSeconds * 1000,
        nodePath: this.config.verify.nodePath,
        signal,
        content,
        sandbox: this.sandbox,
      });
    } catch (err) {
      if (signal?.aborted || ai.isAbortError(err)) throw err;
      evidence = { checked: false, syntax: null, run: null, note: `The automatic check failed: ${err.message}` };
    }
    evidence.file = this.label(file);
    if (evidence.run) this.audit.record("code.run", { what: "lesson file", file: evidence.file, sandboxed: Boolean(evidence.run.sandboxed), unsaved: Boolean(evidence.unsaved), ok: evidence.run.ok, timedOut: evidence.run.timedOut, denials: evidence.run.denials ?? [] });
    else if (evidence.notRun) this.audit.record("code.not-run", { what: "lesson file", file: evidence.file, reason: evidence.note });
    return evidence;
  }

  async runReview({ file, reviewMode, focus = "", exclude = [] }, signal) {
    const mode = reviewMode ?? this.state.reviewMode;
    const engineering = mode === "engineering";
    const model = this.activeModel();
    const ctx = this.context(model);
    const fileLabel = this.label(file);
    const codeLanguage = LANGUAGES[path.extname(file).toLowerCase()] ?? "code";
    const contextTokens = engineering ? this.config.engineeringContextSize : this.config.contextSize;
    const answerTokens = engineering ? 1600 : (model === this.config.seniorModel ? 2000 : 500);
    const build = (numberedCode, lessonText, evidenceText) => (engineering
      ? prompts.engineeringReviewMessages({ fileLabel, codeLanguage, numberedCode, lessonText, evidenceText, ctx })
      : prompts.reviewMessages({ fileLabel, codeLanguage, numberedCode, lessonText, evidenceText, focus: focus ? conceptName(focus) : "", ctx }));
    // M2 Step 3: the "review" recipe: the requested file (validated editor content or CODE_HERO's disk), its problems,
    // the lesson text, and a FRESH check (C3: never the typed-question cache). No terminal output.
    const bundle = this.contextFor("review", {
      file, exclude, lessonText: this.isInsideRoot(file) ? findLesson(file, this.root) : "",
      contextTokens, answerTokens, reserveText: this.promptChars(build("", "", "")),
    });
    const code = typeof bundle.file?.content === "string" ? bundle.file.content : null;
    if (code === null) {
      const why = bundle.excluded.find((e) => e.source.startsWith("file"))?.reason ?? (bundle.file ? "too big to share" : "it isn't available");
      this.emit("job-error", { message: `Can't read ${fileLabel}: ${why}.` });
      return;
    }
    const evidence = await this.checkFile(file, signal, code);
    const tests = /JavaScript/.test(codeLanguage) ? await this.testsFor(file, code, signal) : null;
    const analysis = this.analysisFor(file, code);
    const testsText = tests ? describeTests(tests.result, tests.exercise) : "";
    const analysisText = analysis ? describeAnalysis(analysis, conceptName) : "";
    const editorFacts = [this.bundleFacts(bundle), testsText, analysisText].filter(Boolean).join("\n");
    // The check result first, then tests, then the code reader; VS Code's problems were budgeted on their own.
    const evidenceText = [this.fitEvidence([describeEvidence(evidence, file), testsText, analysisText], bundle), this.bundleFacts(bundle)].filter(Boolean).join("\n");
    this.lastContext = this.describeBundle(bundle);
    return this.talkToAI({
      title: engineering ? `Full review of ${fileLabel}` : `Reviewing ${fileLabel}`,
      kind: "review",
      reviewMode: mode,
      model,
      messages: build(bundle.code?.text ?? "", bundle.lesson?.text ?? "", evidenceText),
      file,
      code,
      codeLanguage,
      evidence,
      tests,
      analysis,
      // Tests prove correctness. Without tests, the best proof is "it ran without crashing".
      proven: tests ? testsProveIt(tests.result) : undefined,
      facts: `${code}\n${rawEvidenceText(evidence)}\n${editorFacts}`,
      contextSize: contextTokens,
      maxTokens: answerTokens,
      codeLineLimit: engineering ? null : this.codeLimitFor(file, 3),
      secretWarnings: secretWarningsFor(code),
      signal,
    });
  }

  // M1 Step 3: a question you marked "general, no code". Nothing is attached: no file, selection, check results,
  // editor facts or terminal output. The router still runs every content check; anything that fails one is answered
  // on this laptop (fail closed).
  // (M1 Step 4: secrets typed as plain words are now hidden in EVERY request and log by privacy.js.)
  async runGeneralQuestion({ question, allowCloud = true }, signal) {
    const model = this.activeModel();
    await this.talkToAI({
      title: `You asked (general, no code): ${question}`,
      kind: GENERAL_KIND,
      optIn: true,
      allowCloud,
      model,
      messages: prompts.generalQuestionMessages({ question, ctx: this.context(model) }),
      facts: question,
      signal,
    });
  }

  async runQuestion({ question, selection = null, general = false, allowCloud = true, exclude = [] }, signal) {
    if (general === true) return this.runGeneralQuestion({ question, allowCloud }, signal);
    const model = this.activeModel();
    const ctx = this.context(model);
    const answerTokens = model === this.config.seniorModel ? 2000 : 500;
    // M2 Step 3: the "question" recipe decides (WorkContext.assemble): the active window's live file, else the file
    // saved this session (D1); its selection; VS Code's problems; an eligible failed terminal run (D2); the lesson
    // check, cached for typed questions only (D5, C3). It all fits the measured budget, and every cut is recorded.
    const reserve = this.promptChars(prompts.askMessages({ question, fileLabel: "x".repeat(60), numberedCode: "", evidenceText: "", selection: null, fileSource: "the file I have open in VS Code", ctx }));
    const bundle = this.contextFor("question", { exclude, selection, contextTokens: this.config.contextSize, answerTokens, reserveText: reserve });
    const file = bundle.file?.file ?? null;
    const code = typeof bundle.file?.content === "string" ? bundle.file.content : null;
    const fileSource = bundle.file?.chosen === "editor" ? "the file I have open in VS Code" : "the file I saved most recently";
    const factParts = [];
    let facts = question;
    let evidence = null;
    if (code !== null) facts += `\n${code}`;
    if (bundle.check !== "none") {
      evidence = await this.checkForQuestion(bundle, signal);
      const analysis = this.analysisFor(file, code);
      const analysisText = analysis ? describeAnalysis(analysis, conceptName) : "";
      factParts.push(this.fitEvidence([describeEvidence(evidence, file), "", analysisText], bundle));
      facts += `\n${rawEvidenceText(evidence)}\n${analysisText}`;
    }
    const editorFacts = this.bundleFacts(bundle);
    if (editorFacts) {
      factParts.push(editorFacts);
      facts += `\n${editorFacts}`;
    }
    const terminal = this.bundleTerminalFacts(bundle);
    if (terminal) {
      factParts.push(terminal);
      facts += `\n${terminal}`;
    }
    if (bundle.selection?.text) facts += `\n${bundle.selection.text}`;
    this.lastContext = this.describeBundle(bundle);
    await this.talkToAI({
      title: `You asked: ${question}`,
      kind: "question",
      model,
      messages: prompts.askMessages({
        question,
        fileLabel: file && bundle.code ? this.label(file) : "",
        numberedCode: bundle.code?.text ?? "",
        evidenceText: factParts.filter(Boolean).join("\n\n"),
        selection: bundle.selection,
        fileSource,
        ctx,
      }),
      evidence,
      facts,
      proven: evidence?.cached ? false : undefined, // C3: a cached check never proves anything
      contextSize: this.config.contextSize,
      maxTokens: answerTokens,
      codeLineLimit: this.codeLimitFor(file, 8),
      signal,
    });
  }

  /**
   * The lesson check for a typed question: a remembered result for this exact content and these settings (D5), else
   * a fresh run, which is then remembered. Only the "question" recipe gets "cached"; every other task runs fresh (C3).
   */
  async checkForQuestion(bundle, signal) {
    const { file, content } = bundle.file;
    if (bundle.check === "cached" && bundle.checkKey) {
      const hit = this.workContext.cachedCheck(bundle.checkKey);
      if (hit) return { ...structuredClone(hit.evidence), file: this.label(file), cached: { at: hit.at } };
    }
    const evidence = await this.checkFile(file, signal, content);
    if (bundle.check === "cached") this.workContext.rememberCheck(bundle.checkKey, evidence);
    return evidence;
  }

  /** VS Code's facts about the assembled file (its problems, cursor, unsaved changes): only for a live editor file. */
  bundleFacts(bundle) {
    if (bundle.file?.from !== "editor") return "";
    const lines = [];
    const problemsWanted = RECIPES[bundle.task].sources.includes("problems") && !bundle.excluded.some((e) => e.source === "problems");
    if (bundle.problems.length) {
      lines.push("VS Code reports these problems in this file (real editor messages):");
      for (const d of bundle.problems) lines.push(`- Line ${d.line} (${d.severity}): ${d.message}${d.source ? ` [${d.source}${d.code ? ` ${d.code}` : ""}]` : ""}`);
    } else if (problemsWanted) {
      lines.push("VS Code shows no problems in this file (it can't see every bug).");
    }
    if (bundle.cursor) lines.push(`My cursor is on line ${bundle.cursor}.`);
    if (bundle.dirty) lines.push("The file has unsaved changes. The code above is what's in my editor right now.");
    return lines.join("\n");
  }

  /** The assembled terminal run as facts for the prompt (D2: only an eligible failed run ever gets here). */
  bundleTerminalFacts(bundle) {
    const t = bundle.terminal;
    if (!t) return "";
    return `My last terminal command: \`${t.run.commandLine}\` (exit code ${t.run.exitCode ?? "unknown"}). Its real output:\n${t.output || "(no output)"}`;
  }

  /** What went with the last request, as labels and sizes only (never contents): for tests and the Step 4 inspector. */
  describeBundle(bundle) {
    return {
      task: bundle.task,
      file: bundle.file ? { label: this.label(bundle.file.file), from: bundle.file.from ?? null, chosen: bundle.file.chosen } : null,
      included: [...bundle.included],
      excluded: bundle.excluded.map((e) => ({ ...e })),
      truncated: bundle.truncated.map((e) => ({ ...e })),
      check: bundle.check,
      budget: { ...bundle.budget },
    };
  }

  // "Explain this function" from VS Code: teaching, not rewriting.
  async runExplain({ file, code, name, startLine }, signal) {
    const model = this.activeModel();
    const ctx = this.context(model);
    const answerTokens = model === this.config.seniorModel ? 2000 : 500;
    const endLine = startLine + String(code).split(/\r?\n/).length - 1;
    // M2 Step 3: the "explain" recipe: the selected code (it IS the request). The file only shows where it's from, and
    // only if the code really is part of it (the validated editor content, or CODE_HERO's disk). No terminal output.
    const bundle = this.contextFor("explain", {
      file, selection: { text: code, startLine, endLine },
      contextTokens: this.config.contextSize, answerTokens,
      reserveText: this.promptChars(prompts.explainCodeMessages({ name, numberedCode: "", fileLabel: file ? this.label(file) : "", ctx })),
    });
    const shown = bundle.selection?.text ?? "";
    if (!shown) {
      this.info("· There's no code to explain.", "warn");
      return;
    }
    const fileCode = typeof bundle.file?.content === "string" ? bundle.file.content : "";
    this.lastContext = this.describeBundle(bundle);
    await this.talkToAI({
      title: `Explaining ${name || "the selected code"}`,
      kind: "explain",
      model,
      messages: prompts.explainCodeMessages({ name, numberedCode: numberLines(shown, startLine), fileLabel: bundle.file ? this.label(bundle.file.file) : "", ctx }),
      file: fileCode ? bundle.file.file : null,
      code: fileCode || null,
      codeLanguage: bundle.file ? LANGUAGES[path.extname(bundle.file.file).toLowerCase()] ?? "code" : null,
      fixLine: startLine,
      facts: `${code}\n${fileCode}`,
      contextSize: this.config.contextSize,
      maxTokens: answerTokens,
      codeLineLimit: this.codeLimitFor(bundle.file?.file ?? null, 3),
      signal,
    });
  }

  // A coding command failed in VS Code's terminal: explain the REAL output.
  async runTerminalExplain({ run, errorText }, signal) {
    const model = this.activeModel();
    const ctx = this.context(model);
    const answerTokens = model === this.config.seniorModel ? 2000 : 500;
    const pointer = this.fileFromOutput(run.output, run.cwd);
    // M2 Step 3: the "terminal" recipe: this run, only while it's still eligible (D2: the active window, its own
    // workspace, at most 10 minutes old, failed), plus the file its error points to (inside that run's workspace).
    const bundle = this.contextFor("terminal", {
      run, errorFile: pointer?.file ?? null, center: pointer?.line ? [pointer.line, pointer.line] : null,
      contextTokens: this.config.contextSize, answerTokens,
      reserveText: this.promptChars(prompts.terminalExplainMessages({ commandLine: run.commandLine, exitCode: run.exitCode, output: "", errorText, fileLabel: pointer ? this.label(pointer.file) : "", numberedCode: "", ctx })),
    });
    if (!bundle.terminal) {
      this.info(`· \`${run.commandLine}\` failed, but it isn't from the VS Code window you're in now (or it's more than 10 minutes old), so I'm not explaining it.`);
      return;
    }
    const code = bundle.code ? bundle.file.content : "";
    this.lastContext = this.describeBundle(bundle);
    await this.talkToAI({
      title: `Your command failed: ${run.commandLine}`,
      kind: "terminal",
      model,
      messages: prompts.terminalExplainMessages({
        commandLine: run.commandLine,
        exitCode: run.exitCode,
        output: bundle.terminal.output,
        errorText,
        fileLabel: code ? this.label(bundle.file.file) : "",
        numberedCode: bundle.code?.text ?? "",
        ctx,
      }),
      file: code ? bundle.file.file : null,
      code: code || null,
      codeLanguage: code ? LANGUAGES[path.extname(bundle.file.file).toLowerCase()] ?? "code" : null,
      fixLine: code ? pointer?.line ?? null : null,
      facts: `${run.commandLine}\n${run.output}\n${code}`,
      contextSize: this.config.contextSize,
      maxTokens: answerTokens,
      codeLineLimit: this.codeLimitFor(code ? bundle.file.file : null, 3),
      signal,
    });
  }

  /**
   * Learning Mode hides long solution code ONLY in lessons (lessons/), where writing it yourself is
   * the point. Your own projects (projects/, or any folder open in VS Code) always get the full code.
   * (Found 2026-11-13: Groq wrote a working shopping API for the learner's backend/server.js, and
   * Learning Mode hid it. That broke the lessons/projects rule agreed in Phase 4.5.)
   */
  codeLimitFor(file, limit) {
    if (this.state.reviewMode === "engineering") return null;
    const target = file ?? this.activeEditor()?.file ?? null;
    return target && isLessonFile(target, this.root) ? limit : null;
  }

  // A guided session (preview): understand the goal, plan small steps, and let YOU write step 1.
  async runGuided({ goal, file }, signal) {
    const model = this.activeModel();
    const ctx = this.context(model);
    const answerTokens = model === this.config.seniorModel ? 2000 : 500;
    // M2 Step 3: the "guided" recipe: the goal, plus the requested file's window if there is one.
    const bundle = this.contextFor("guided", {
      file, contextTokens: this.config.contextSize, answerTokens,
      reserveText: this.promptChars(prompts.guidedSessionMessages({ goal, fileLabel: file ? this.label(file) : "", numberedCode: "", ctx })),
    });
    const code = bundle.code ? bundle.file.content : "";
    this.lastContext = this.describeBundle(bundle);
    await this.talkToAI({
      title: `Guided session: ${goal}`,
      kind: "guided",
      model,
      messages: prompts.guidedSessionMessages({ goal, fileLabel: code ? this.label(bundle.file.file) : "", numberedCode: bundle.code?.text ?? "", ctx }),
      facts: `${goal}\n${code}`,
      contextSize: this.config.contextSize,
      maxTokens: answerTokens,
      codeLineLimit: 3, // guided sessions always keep the important code for you to write
      signal,
    });
  }

  // The 💡 Explain button: explain a real VS Code problem message.
  async runProblem({ file, problem }, signal) {
    const model = this.activeModel();
    const ctx = this.context(model);
    const answerTokens = model === this.config.seniorModel ? 2000 : 500;
    // M2 Step 3: the "problem" recipe: that problem (only while VS Code still reports it) and the file around its line.
    const bundle = this.contextFor("problem", {
      file, problem, contextTokens: this.config.contextSize, answerTokens,
      reserveText: this.promptChars(prompts.problemMessages({ problem, fileLabel: this.label(file), numberedCode: "", ctx })),
    });
    if (!bundle.problems.length) {
      this.info("· VS Code doesn't show that problem any more.");
      return;
    }
    const code = typeof bundle.file?.content === "string" ? bundle.file.content : "";
    this.lastContext = this.describeBundle(bundle);
    await this.talkToAI({
      title: `VS Code problem on line ${problem.line}`,
      kind: "problem",
      model,
      messages: prompts.problemMessages({ problem, fileLabel: this.label(file), numberedCode: bundle.code?.text ?? "", ctx }),
      file,
      code: code || null,
      codeLanguage: LANGUAGES[path.extname(file).toLowerCase()] ?? "code",
      fixLine: problem.line,
      facts: `${code}\n${problem.message}`,
      contextSize: this.config.contextSize,
      maxTokens: answerTokens,
      codeLineLimit: this.codeLimitFor(file, 3),
      signal,
    });
  }

  async runScreenshot(countdown, signal) {
    const model = this.config.visionModel;
    if (!this.hasModel(model)) {
      this.info(`Screenshots need ${model}. Install it with: ollama pull ${model}`, "warn");
      return;
    }
    for (let seconds = countdown; seconds >= 1; seconds--) {
      this.emit("countdown", seconds);
      await wait(1000, signal);
    }
    const { imageBase64, lines } = await this.deps.captureScreen();
    if (signal?.aborted) throw abortError();
    const screenText = lines.join("\n").slice(0, 3000);
    await this.talkToAI({
      title: "Looking at your screen",
      kind: "screenshot",
      model,
      messages: prompts.screenshotMessages({ imageBase64, screenText, ctx: this.context(model) }),
      facts: screenText,
      codeLineLimit: this.codeLimitFor(null, 3),
      signal,
    });
  }

  async runWatchExplain({ errorText, screenText, app, quiet }, signal) {
    const model = this.activeModel();
    await this.talkToAI({
      title: `I spotted an error on your screen (${app})`,
      kind: "watch",
      model,
      messages: prompts.watchExplainMessages({ errorText, screenText, app, ctx: this.context(model) }),
      facts: screenText,
      codeLineLimit: this.codeLimitFor(null, 3),
      quiet,
      signal,
    });
  }

  // Thinking models (like qwen3) are much faster with thinking off, except in senior mode.
  async thinkSetting(model) {
    if (!this.state.capabilities.has(model)) {
      try {
        const info = await this.ollama.show(model);
        this.state.capabilities.set(model, info.capabilities ?? []);
      } catch {
        this.state.capabilities.set(model, []);
      }
    }
    const canThink = this.state.capabilities.get(model).includes("thinking");
    return canThink && model !== this.config.seniorModel ? false : undefined;
  }

  // Sends messages to the AI, shows the answer as it arrives, then fact-checks it.
  async talkToAI({
    title, kind, model, messages, signal, file = null, code = null, codeLanguage = null,
    evidence = null, facts = "", reviewMode = null, contextSize, maxTokens, codeLineLimit = null, quiet = false,
    fixLine = null, tests = null, analysis = null, proven = undefined, transform = null, secretWarnings = [], optIn = false,
    allowCloud = true,
  }) {
    const route = this.chooseBrain(kind, messages, { optIn, allowCloud });
    this.emit("job-start", {
      kind, title, model: this.brainLabel(route, model), reviewMode, brain: route.cloud ? "cloud" : "local",
      file: file ? this.label(file) : null,
      code,
      codeLanguage,
    });
    // Real facts are announced right after job-start, so the window shows them with the answer.
    if (evidence) {
      this.emit("evidence", { file: evidence.file, ...summarizeEvidence(evidence), output: evidence.run?.output ?? evidence.syntax?.output ?? "" });
    }
    if (tests && file) this.emitTests(file, tests);
    if (analysis && file) this.emit("analysis", { file: this.label(file), concepts: analysis.concepts, mistakes: analysis.mistakes, ok: analysis.ok });
    const started = Date.now();
    const answer = await this.askAI({ kind, model, messages, route, signal, contextSize, maxTokens, engineering: reviewMode === "engineering" });
    return this.finishJob({
      kind, title, model: answer.model, raw: answer.raw, started, file, codeLanguage, evidence, facts,
      reviewMode, codeLineLimit, quiet, signal, fixLine, proven, transform, brain: answer.brain, fallbackNote: answer.fallbackNote,
      hiddenSecrets: answer.hidden, secretWarnings, mask: answer.mask,
    });
  }

  /** The label the window shows for a job before it starts: "☁ gpt-oss-120b" or the local model. */
  brainLabel(route, model) {
    return route.cloud ? `☁ ${shortModel(this.config.cloud.model)}` : model;
  }

  /**
   * Asks a brain and streams the answer as "token" events: Groq first (when route.cloud),
   * the local model if Groq can't answer. Returns { raw, brain, model, fallbackNote }.
   * Used by every AI job (talkToAI) and by Code with me (cowork.js).
   * M0 Step 2: EVERY request (Groq and Ollama) goes through protectMessages first, so secrets become one-way
   * placeholders (⟦REDACTED:groq-key#1⟧) and the AI never receives a real value. `hidden` says how many.
   */
  async askAI({ kind, model, messages, route = this.chooseBrain(kind, messages), signal, contextSize, maxTokens, engineering = false }) {
    const original = messages;
    const privacy = protectMessages(messages);
    messages = privacy.messages;
    // M1 Step 3 backstop: whatever route a caller passed in, nothing reaches the cloud unless THIS request, exactly as
    // it would be sent, still classifies as a checked general question the learner opted into, with no secret hidden
    // from it. Otherwise it's answered on this laptop, and that's recorded (labels only, never the content).
    // M1 Step 4 check 3: whatever route was passed in, the cloud must be usable RIGHT NOW (not switched off by a 402
    // or a bad key, not paused). Otherwise this request is answered locally.
    if (route.cloud && !this.cloudReady()) {
      route = { ...route, cloud: false, reason: this.cloudState.disabledReason ? "cloud-off" : "cloud-paused", provider: this.ollama.provider, privacy: "local" };
    }
    if (route.cloud) {
      const recheck = classifyRequest({ kind, messages: original, optIn: route.optIn === true });
      const why = privacy.hidden > 0 ? "secret" : (recheck.dataClass === "general" ? null : recheck.why);
      if (why) {
        this.audit.record("route.blocked-by-privacy", { kind, why, provider: route.provider ?? null, stage: "before-sending" });
        route = { ...route, cloud: false, reason: "private-code-stays-local", provider: this.ollama.provider, privacy: "local", dataClass: "private-code", why };
      }
    } else if (route.optIn && route.dataClass === "private-code") {
      // You marked it general, but a content check kept it here.
      this.audit.record("route.blocked-by-privacy", { kind, why: route.why ?? null, provider: this.cloud?.provider ?? null, stage: "content-check" });
    }
    let gotResponse = false;
    const slowHint = setTimeout(() => { if (!gotResponse) this.emit("loading"); }, 5000);
    let raw;
    let brain = "local";
    let fallbackNote = null;
    let streamed = false;
    const onThinking = () => {
      if (!gotResponse) this.emit("thinking");
      gotResponse = true;
    };
    const onToken = (piece) => {
      gotResponse = true;
      streamed = true;
      this.emit("token", piece);
    };
    const localMaxTokens = maxTokens ?? (model === this.config.seniorModel ? 2000 : 500);
    try {
      if (route.cloud) {
        try {
          raw = await this.askCloud({ messages, maxTokens: localMaxTokens, engineering, signal, onThinking, onToken });
          brain = "cloud";
        } catch (err) {
          if (!(err instanceof CloudError) || signal?.aborted) throw err;
          this.cloudFailed(err);
          const why = describeProviderError(err, this.cloud.label ?? "Groq"); // Groq's words are unchanged
          fallbackNote = `☁ ${why}, so this answer came from ${model} on your laptop.`;
          if (!this.localAvailable) throw new Error(`${why}, and Ollama isn't running, so nobody can answer right now. Start the Ollama app as a backup.`);
          this.recordProviderUsage(this.cloud.provider ?? "groq", { fallback: true }); // answered on the laptop instead
          this.info(fallbackNote, "warn");
          this.emit("job-reset", { model, hadPartial: streamed }); // new label, and throw away any half answer
          streamed = false;
        }
      }
      if (brain === "local") {
        if (!this.localAvailable && !this.cloud) {
          // M1 Step 6: no AI at all (Ollama down, no cloud provider). A clear answer, not a connection error.
          throw new Error("Ollama isn't running, so there's no AI answer right now (your code never goes to the cloud). Lesson runs, exercise tests, live comments, the secret scan and the audit log still work. Start the Ollama app: I'll notice when it's running.");
        }
        if (!this.localAvailable && this.cloud) {
          throw new Error(route.reason === "screen-text-stays-local" || route.reason === "images-stay-local"
            ? "Reading your screen needs Ollama, because screen text never goes to the cloud. Start the Ollama app."
            : route.reason === "private-code-stays-local"
              ? "This request includes your code or project, so it stays on this laptop, and Ollama isn't running. Start the Ollama app. (A general question marked \"no code\" can still go to Groq.)"
              : "Groq is paused and Ollama isn't running, so nobody can answer right now. Start the Ollama app as a backup.");
        }
        await this.useOnlyThisModel(model);
        const think = await this.thinkSetting(model);
        if (signal?.aborted) throw abortError();
        const localId = this.ollama.provider;
        this.recordProviderUsage(localId, { request: true, model }); // usage (M1 Step 5): counts and labels only
        let stats = null;
        try {
          raw = await this.ollama.chat({
            model,
            messages,
            // M1 Step 4: generous timeouts (the first model load takes ~90 s); Stop still works at any time.
            firstTokenMs: this.config.reliability.ollamaFirstTokenSeconds * 1000,
            idleMs: this.config.reliability.ollamaIdleSeconds * 1000,
            keepAlive: this.keepAlive(),
            contextSize: contextSize ?? this.config.contextSize,
            maxTokens: localMaxTokens,
            think,
            signal,
            onThinking,
            onToken,
            onStats: (s) => { stats = s; },
          });
        } catch (err) {
          if (!signal?.aborted && !ai.isAbortError(err)) {
            this.recordProviderUsage(localId, { error: err?.code === "OLLAMA_TIMEOUT" ? "ollama-timeout" : /fetch failed|ECONNREFUSED|ECONNRESET/i.test(`${err?.message} ${err?.cause?.code}`) ? "network" : "other" });
          }
          throw err;
        }
        // Ollama's own numbers where it REPORTED them; a count it left out (a cached prompt) is estimated, never 0.
        this.recordProviderUsage(localId, {
          tokens: { prompt: stats?.reported?.prompt ? stats.promptCount : null, completion: stats?.reported?.completion ? stats.evalCount : null },
          estimate: { prompt: estimateTokens(messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n")), completion: estimateTokens(raw) },
        });
      }
    } finally {
      clearTimeout(slowHint);
    }
    if (signal?.aborted) throw abortError();
    // M0 Step 3: who answered and how many secrets were hidden. Never the question, the code or the answer.
    // M1 Step 3: plus which provider answered, what the request carried, and that provider's privacy class.
    this.audit.record("ai.request", {
      kind, brain, model: brain === "cloud" ? shortModel(this.config.cloud.model) : model,
      provider: brain === "cloud" ? route.provider : this.ollama.provider, dataClass: route.dataClass ?? null,
      privacyClass: brain === "cloud" ? route.privacy : "local", hiddenSecrets: privacy.hidden, fallback: Boolean(fallbackNote),
    });
    return { raw, brain, model: brain === "cloud" ? this.brainLabel(route, model) : model, fallbackNote, hidden: privacy.hidden, mask: privacy.mask };
  }

  /**
   * One Groq answer. Senior mode asks the same model to think harder. M1 Step 4:
   *   - BEFORE sending: a limit Groq already reported (0 requests left today, too few tokens left this minute) means
   *     it isn't sent at all; Groq pauses until that limit resets (providers/health.js limitProblem).
   *   - temporary failures are retried (at most cloudRetries), never after the first streamed piece, and Stop always
   *     wins (providers/reliability.js). Every attempt is counted locally as a request.
   */
  async askCloud({ messages, maxTokens, engineering, signal, onThinking, onToken }) {
    const senior = this.state.mode === "senior";
    const r = this.config.reliability;
    const answerRoom = fitMaxTokens(messages, cloudMaxTokens(maxTokens, { engineering: engineering || senior }), this.cloudState.limits?.tokensPerMinute);
    const promptEstimate = Math.ceil(JSON.stringify(messages ?? []).length / 3.5);
    const blocked = limitProblem(this.cloudState, { neededTokens: promptEstimate + Math.min(answerRoom, 1024), options: this.healthOptions() });
    const id = this.cloud.provider ?? "groq";
    if (blocked) {
      const notSent = new CloudError(blocked.reason === "daily-limit" ? "no requests left today" : "this minute's token limit would be exceeded", { reason: "rate-limit", retryAfterSeconds: Math.ceil(blocked.seconds) });
      notSent.notSent = true; // usage: stopped BEFORE sending (no request reached Groq)
      throw notSent;
    }
    const result = await withRetries(async (attempt) => {
      this.recordProviderUsage(id, { request: true, model: shortModel(this.config.cloud.model) });
      return this.cloud.chat({
        model: this.config.cloud.model,
        messages,
        maxTokens: answerRoom,
        reasoningEffort: senior ? "high" : this.config.cloud.reasoningEffort,
        timeoutMs: this.config.cloud.timeoutSeconds * 1000,
        signal,
        // From the first piece on (an answer word or hidden thinking), a failure is never retried.
        onThinking: () => { attempt.streamed = true; onThinking?.(); },
        onToken: (piece) => { attempt.streamed = true; onToken?.(piece); },
        onLimits: (limits) => recordLimits(this.cloudState, limits),
      });
    }, {
      // The first request after an outage is a probe: one attempt only (check 1: no retry burst per probe).
      maxRetries: isProbe(this.cloudState) ? 0 : r.cloudRetries,
      baseMs: r.retryBaseMs, maxMs: r.retryMaxMs, shortWaitSeconds: r.shortRateLimitWaitSeconds, signal,
      sleep: this.retrySleep,
      onRetry: () => this.recordProviderUsage(id, { retry: true }),
    });
    // Groq's own numbers where it reported them; otherwise an estimate, kept apart and labeled as one.
    this.recordProviderUsage(id, {
      tokens: { prompt: result.usage?.promptTokens ?? null, completion: result.usage?.completionTokens ?? null },
      estimate: { prompt: estimateTokens(messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n")), completion: estimateTokens(result.text) },
      limits: result.limits,
    });
    if (!result.text.trim()) throw new CloudError("empty answer", { reason: "server" });
    recordSuccess(this.cloudState); // a working answer closes the circuit (a rate-limit pause isn't affected)
    return result.text;
  }

  async finishJob({ kind, title, model, raw, started, file, codeLanguage, evidence, facts, reviewMode, codeLineLimit, quiet, signal, fixLine = null, proven, transform = null, brain = "local", fallbackNote = null, hiddenSecrets = 0, secretWarnings = [], mask = null }) {
    // M0 Step 2: values hidden in this job's AI request are hidden in its title and answer too (window + logs),
    // even where no pattern would recognize them. `mask` is used here and then dropped (never stored on the job).
    if (mask) {
      title = mask(title);
      raw = mask(raw);
    }
    // 1. Fact-check: remove invented errors and unchecked "fixed" claims
    //    (after removing line numbers the AI copied into its code). Groq's answers are checked too.
    const checked = factCheck(stripCopiedLineNumbers(raw), { evidence: facts, proven: proven ?? provedWorking(evidence) });
    let answer = checked.text;
    const notes = [...checked.notes];
    if (fallbackNote) notes.push(fallbackNote);
    // Privacy notes (🔑) come from code, never from the AI.
    notes.push(...secretWarnings);
    if (hiddenSecrets) notes.push(`🔑 ${hiddenSecrets === 1 ? "1 secret was" : `${hiddenSecrets} secrets were`} hidden before asking the AI: it only saw ⟦REDACTED⟧ placeholders, never the real ${hiddenSecrets === 1 ? "value" : "values"}.`);
    // 2. Extra rules from the caller, like the hint ladder's level limits.
    if (transform) {
      const extra = transform(answer);
      answer = extra.text;
      notes.push(...(extra.notes ?? []));
    }

    // 2. Learning Mode: hide long solution code. Engineering Mode: syntax-check Kiritan's own code.
    let engineering = null;
    let implementationCheck = null;
    if (reviewMode === "engineering") {
      engineering = prompts.parseEngineering(answer);
      if (engineering.code && /JavaScript/.test(codeLanguage ?? "")) {
        implementationCheck = await this.checkSuggestedCode(engineering.code.code, file, signal);
      } else if (!engineering.code) {
        notes.push("This review is missing the complete code (section C). Small models sometimes skip it, so try 🧾 Full review again.");
      }
    } else if (codeLineLimit) {
      const hidden = hideLongCode(answer, codeLineLimit);
      answer = hidden.text;
      if (hidden.hidden) notes.push("Hid long code (Learning Mode). Press 🧾 Full review if you want the complete code.");
    }

    const sections = prompts.parseSections(answer);
    const lineSource = sections.fix ?? engineering?.review ?? "";
    const job = {
      kind, title, model, answer, sections, engineering, implementationCheck, notes, quiet,
      reviewMode, brain,
      summary: prompts.extractSay(answer),
      fixLine: fixLine ?? (Number(lineSource.match(/line\s*(\d+)/i)?.[1]) || null),
      seconds: Math.round((Date.now() - started) / 1000),
      file: file ? this.label(file) : null,
      path: file ?? null,
      evidence: summarizeEvidence(evidence),
    };
    this.writeLog(job, raw);
    const entry = this.appendActivity(job);
    this.emit("job-done", job);
    this.emit("activity", { entry, today: this.todayActivity(), stats: this.todayStats() });
    return job;
  }

  // Checks Kiritan's OWN suggested code before showing it as the "senior" version.
  // Syntax check always. For lesson files it is also run (if it's safe to run), because
  // a syntax check misses things like print() that crash at runtime (found by the benchmark).
  async checkSuggestedCode(code, file, signal) {
    const options = { nodePath: this.config.verify.nodePath, timeoutMs: this.config.verify.timeoutSeconds * 1000, signal };
    const syntax = await syntaxCheckCode(code, options);
    if (!syntax.ok) return { ok: false, label: "⚠ Kiritan's code has a syntax error, so don't trust it.", output: syntax.output };
    if (!file || !this.config.verify.runLessonFiles || !isLessonFile(file, this.root)) {
      return { ok: true, label: "✓ Syntax checked (not run)" };
    }
    const run = await runSnippet(code, { ...options, sandbox: this.sandbox });
    if (run.ran) this.audit.record("code.run", { what: "Kiritan's suggested code", file: this.label(file), sandboxed: true, ok: run.ok, timedOut: run.timedOut, denials: run.denials ?? [] });
    if (!run.ran) return { ok: true, label: `✓ Syntax checked (not run: ${run.reason})` };
    // M0 Step 5: anything the sandbox blocked fails the check; every run result says where it comes from.
    if (run.denials?.length) return { ok: false, label: `⚠ blocked: ${run.denials.join("; ")}. Don't trust Kiritan's code.`, output: run.output };
    if (run.timedOut) return { ok: false, label: "⚠ Kiritan's code didn't finish within the time limit, so don't trust it.", output: run.output };
    if (!run.ok) return { ok: false, label: `⚠ Kiritan's code crashed when run (${run.error}), so don't trust it.`, output: run.output };
    return { ok: true, label: "✓ Kiritan's code ran with no errors (reported by the sandboxed run)", output: run.output };
  }

  // Keeps only one AI model in memory at a time, so your laptop stays fast.
  async useOnlyThisModel(model) {
    if (this.state.loadedModel && this.state.loadedModel !== model) {
      try { await this.ollama.unload(this.state.loadedModel); } catch { /* it may already be gone */ }
    }
    this.state.loadedModel = model;
  }

  // ---------- Screen watch ----------
  // Every few seconds, while your editor or terminal is in front AND Kiritan is idle:
  //   1. Windows OCR reads the text on your screen (skipped when the screen barely changed).
  //   2. Plain code (errors.js) looks for real error messages. No AI here, so nothing is invented.
  //   3. Only a NEW error becomes a job, and the AI explains it using the real error text.

  async watchScreenTick() {
    if (this.current || this.queue.length || this.state.watchBusy) return;
    this.state.watchBusy = true;
    try {
      const shot = await this.deps.captureIfCoding(this.config.screenWatch.apps);
      if (!shot) return; // Your editor isn't in front, so I don't look.
      const previous = this.state.lastScreenHash;
      if (previous && differentBits(previous, shot.hash) < this.config.screenWatch.minChangeBits) return;
      this.state.lastScreenHash = shot.hash;

      const found = findErrors(shot.lines);
      if (!found) {
        this.state.lastErrorSignature = null;
        this.emit("watch-ok", { app: shot.app });
        return;
      }
      if (found.signature === this.state.lastErrorSignature) return; // I already told you about this one.
      this.state.lastErrorSignature = found.signature;

      const now = Date.now();
      const quiet = now - this.state.lastScreenSpokeAt < this.config.screenWatch.speakCooldownSeconds * 1000;
      if (!quiet) this.state.lastScreenSpokeAt = now;
      this.enqueue({
        type: "watch",
        auto: true,
        errorText: found.text,
        screenText: shot.lines.join("\n").slice(0, 2500),
        app: shot.app,
        quiet,
      });
    } catch (err) {
      this.info(`Screen watch: ${friendlyError(err)}`, "warn");
    } finally {
      this.state.watchBusy = false;
    }
  }

  // ---------- Context for the AI ----------

  // Reads your current phase from PROGRESS.md, so the AI explains things at your level.
  // (Phase 6 replaces this with a real learner profile.)
  currentLevel() {
    try {
      const progress = fs.readFileSync(path.join(this.root, "PROGRESS.md"), "utf8");
      const match = progress.match(/\*\*Current phase:\*\*\s*(.+)/);
      if (match) return `beginner, ${match[1].trim()}`;
    } catch { /* no progress file yet */ }
    return "beginner";
  }

  // ---------- Logs: what you've done ----------

  writeLog({ kind, title, model, answer, notes }, raw) {
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      const now = new Date();
      const time = now.toTimeString().slice(0, 5);
      const noteText = notes?.length ? `\n\n> 🛡 Fact check: ${notes.join(" ")}\n>\n> Original answer before the fact check:\n> ${String(raw).trim().split("\n").join("\n> ")}` : "";
      // M0 Step 2: secrets hidden and your home folder written as "~" before anything reaches the disk.
      fs.appendFileSync(
        path.join(this.logDir, `${localDay(now)}.md`),
        scrubText(`\n## ${time} · ${kind} · ${title} · ${model}\n\n${answer.trim()}${noteText}\n`),
      );
    } catch {
      // Saving the log should never crash the mentor.
    }
  }

  /**
   * Records a learning event (quiz answer, test run, hint used, teach step...).
   * These are the evidence Phase 6 will use to track what you really know.
   */
  recordEvent(event, { emit = true } = {}) {
    const entry = scrubDeep({ time: new Date().toISOString(), day: localDay(), ...event }); // M0: no secrets on disk
    const cache = this.readActivity(); // load old entries BEFORE writing (see appendActivity)
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      fs.appendFileSync(this.activityFile, `${JSON.stringify(entry)}\n`);
    } catch { /* never crash because of logging */ }
    cache.push(entry);
    if (emit) this.emit("activity", { entry, today: this.todayActivity(), stats: this.todayStats() });
    return entry;
  }

  appendActivity(job) {
    const entry = scrubDeep({ // M0: no secrets on disk
      time: new Date().toISOString(),
      day: localDay(),
      kind: job.kind,
      title: job.title,
      file: job.file,
      model: job.model,
      reviewMode: job.reviewMode,
      good: job.sections.good ?? "",
      fix: job.sections.fix ?? "",
      say: job.summary,
      seconds: job.seconds,
      evidence: job.evidence?.status ?? null,
      factChecks: job.notes.length,
    });
    const cache = this.readActivity(); // load the old entries BEFORE writing, so this one isn't counted twice
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      fs.appendFileSync(this.activityFile, `${JSON.stringify(entry)}\n`);
    } catch { /* never crash because of logging */ }
    cache.push(entry);
    return entry;
  }

  // Read the activity log from disk once, then keep it in memory.
  readActivity() {
    if (!this.activityCache) {
      try {
        this.activityCache = fs.readFileSync(this.activityFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => { try { return JSON.parse(line); } catch { return null; } })
          .filter(Boolean);
      } catch {
        this.activityCache = [];
      }
    }
    return this.activityCache;
  }

  /** Today's activity, newest first. */
  todayActivity() {
    const today = localDay();
    return this.readActivity().filter((entry) => entry.day === today).reverse();
  }

  todayStats() {
    const all = this.readActivity();
    const today = localDay();
    const entries = all.filter((entry) => entry.day === today);
    const reviews = entries.filter((entry) => entry.kind === "review");

    const activeDays = new Set(all.map((entry) => entry.day));
    let streak = 0;
    const day = new Date();
    while (activeDays.has(localDay(day))) {
      streak++;
      day.setDate(day.getDate() - 1);
    }

    const quizzes = entries.filter((entry) => entry.kind === "quiz");
    return {
      reviews: reviews.length,
      files: new Set(reviews.map((entry) => entry.file)).size,
      bugsFound: reviews.filter((entry) => entry.fix && !/nothing major/i.test(entry.fix)).length,
      questions: entries.filter((entry) => entry.kind === "question").length,
      quizCorrect: quizzes.filter((entry) => entry.correct).length,
      quizTotal: quizzes.length,
      streak,
    };
  }
}

// ---------- Helpers (exported for tests) ----------

/** True if the file has something besides comments and blank space. */
export function hasRealCode(code, ext) {
  let rest = code
    .replace(/\/\*[\s\S]*?\*\//g, "")   // /* block comments */
    .replace(/<!--[\s\S]*?-->/g, "")     // <!-- HTML comments -->
    .replace(/(^|\s)\/\/.*$/gm, "$1");   // // line comments
  if (ext === ".py") rest = rest.replace(/^\s*#.*$/gm, ""); // # Python comments
  return rest.replace(/\s/g, "").length >= 3;
}

export function numberLines(code, startAt = 1) {
  const maxLines = 400;
  const lines = code.split(/\r?\n/);
  const shown = lines.slice(0, maxLines).map((line, i) => `${String(i + startAt).padStart(3)}| ${line}`);
  if (lines.length > maxLines) shown.push(`... (${lines.length - maxLines} more lines not shown)`);
  return shown.join("\n");
}

// (M2 Step 1: editor messages are validated in workcontext.js, the one place that receives them.)

// Finds the LESSON.md for this file (in its folder or a parent folder), so the AI knows the task.
function findLesson(file, root) {
  let dir = path.dirname(file);
  while (dir.startsWith(root)) {
    const lesson = path.join(dir, "LESSON.md");
    if (fs.existsSync(lesson)) return fs.readFileSync(lesson, "utf8").slice(0, 3500);
    if (dir === root) break;
    dir = path.dirname(dir);
  }
  return "";
}

/** How many positions differ between two screen fingerprints ("0101..." strings). */
export function differentBits(a, b) {
  if (a.length !== b.length) return Infinity;
  let count = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) count++;
  return count;
}
