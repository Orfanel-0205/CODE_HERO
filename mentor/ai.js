// Talks to Ollama: the free AI engine running on your own laptop.
// Ollama API docs: https://github.com/ollama/ollama/blob/main/docs/api.md
//
// Want to use a different AI later (for example a free cloud API)?
// Write the same functions for it in a new file and switch the import in core.js.

const JSON_HEADERS = { "Content-Type": "application/json" };

/** True when an error just means "this was cancelled on purpose". */
export function isAbortError(err) {
  return err?.name === "AbortError" || err?.code === "ABORT_ERR";
}

/** Returns the names of the models installed in Ollama, like "gemma3:4b". */
export async function listModels(url) {
  const res = await fetch(`${url}/api/tags`);
  if (!res.ok) throw new Error(await readError(res));
  const data = await res.json();
  return data.models.map((model) => model.name);
}

/** Details about one model, including its capabilities ("completion", "vision", "thinking"...). */
export async function show(url, model) {
  return post(`${url}/api/show`, { model });
}

/** The models in memory right now, with how much of each sits on the GPU. */
export async function ps(url) {
  const res = await fetch(`${url}/api/ps`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()).models ?? [];
}

/** Loads a model into memory so the next answer starts faster. */
export async function load(url, model, keepAlive) {
  await post(`${url}/api/generate`, { model, keep_alive: keepAlive, stream: false });
}

/** Removes a model from memory right away, to free your GPU and RAM. */
export async function unload(url, model) {
  await post(`${url}/api/generate`, { model, keep_alive: 0, stream: false });
}

/**
 * Sends a conversation to the AI and streams the answer back piece by piece.
 * - onToken(text) runs for every new piece of the answer.
 * - onThinking() runs while a reasoning model is still thinking.
 * - onStats(stats) runs at the end with Ollama's speed numbers.
 * - signal: an AbortSignal. Aborting closes the connection, and Ollama stops generating.
 * - think: false turns off "thinking" on models that support it (like qwen3). Leave it undefined otherwise.
 * Returns the full answer when it's finished.
 */
export async function chat({
  url, model, messages, keepAlive, contextSize, maxTokens,
  temperature = 0.3, think, signal, onToken, onThinking, onStats,
}) {
  const body = {
    model,
    messages,
    stream: true,
    keep_alive: keepAlive,
    options: { temperature, num_ctx: contextSize, num_predict: maxTokens },
  };
  if (think !== undefined) body.think = think;

  const res = await fetch(`${url}/api/chat`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(await readError(res));

  let answer = "";
  const handleLine = (line) => {
    if (!line.trim()) return;
    const data = JSON.parse(line);
    if (data.error) throw new Error(data.error);
    if (data.message?.thinking) onThinking?.();
    const piece = data.message?.content ?? "";
    if (piece) {
      answer += piece;
      onToken?.(piece);
    }
    if (data.done) {
      onStats?.({
        evalCount: data.eval_count ?? 0,
        evalSeconds: (data.eval_duration ?? 0) / 1e9,
        promptCount: data.prompt_eval_count ?? 0,
        promptSeconds: (data.prompt_eval_duration ?? 0) / 1e9,
        loadSeconds: (data.load_duration ?? 0) / 1e9,
        totalSeconds: (data.total_duration ?? 0) / 1e9,
        doneReason: data.done_reason ?? "",
        // M1 Step 5: did Ollama REPORT these counts? (It leaves prompt_eval_count out when the prompt was cached; the
        // 0s above are then not real numbers, and usage tracking mustn't store them as measured.)
        reported: { prompt: data.prompt_eval_count != null, completion: data.eval_count != null },
      });
    }
  };

  // While the AI writes, Ollama sends one small JSON object per line.
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  }
  handleLine(buffer + decoder.decode());
  return answer;
}

async function post(endpoint, body) {
  const res = await fetch(endpoint, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(await readError(res));
  return res.json();
}

async function readError(res) {
  const text = await res.text();
  try {
    return JSON.parse(text).error ?? text;
  } catch {
    return text || `Ollama answered with HTTP ${res.status}`;
  }
}
