// How Kiritan speaks: short, clear sentences, one at a time. Code is NEVER read aloud.
//
//   prepareSpeechText  cleans text for the voice: skips code, shortens paths, says symbols as words
//   splitSentences     cuts it into sentences, so the first one can play while the next is being made
//   SpeechPipeline     makes the audio sentence by sentence and sends each piece as soon as it's ready.
//                      A newer speech (or Stop) cancels the rest immediately.

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

export function numberToWords(n) {
  if (!Number.isInteger(n) || n < 0 || n > 9999) return String(n).split("").map((d) => ONES[d] ?? d).join(" ");
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberToWords(n % 100)}` : ""}`;
  return `${numberToWords(Math.floor(n / 1000))} thousand${n % 1000 ? ` ${numberToWords(n % 1000)}` : ""}`;
}

// Symbols developers say out loud. Longest first, so "!==" isn't read as "!" + "==".
const SYMBOL_WORDS = [
  [/!==/g, " is not equal to "], [/===/g, " triple equals "], [/!=/g, " is not equal to "], [/==/g, " double equals "],
  [/=>/g, " arrow "], [/&&/g, " and "], [/\|\|/g, " or "], [/<=/g, " is at most "], [/>=/g, " is at least "],
];

// Inline code: a short name is spoken ("greet", "console dot log"); anything longer is "this code".
function speakInlineCode(code) {
  const c = code.trim();
  if (c.length > 24 || /[;{}=<>+]/.test(c) || /\s/.test(c.replace(/\(.*\)$/, ""))) return "this code";
  return c.replace(/\(.*\)$/, "").replace(/\./g, " dot ");
}

/** Cleans text for the voice. Japanese mode keeps digits and symbols (VOICEVOX reads them in Japanese). */
export function prepareSpeechText(text, language = "english") {
  const english = language !== "japanese";
  let t = String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")                    // code blocks: never read aloud
    .replace(/https?:\/\/\S+/g, " a link ")
    .replace(/`([^`\n]+)`/g, (_, code) => speakInlineCode(code))
    .replace(/(?:[A-Za-z]:)?(?:[\w.-]+[\\/])+([\w.-]+\.\w{1,5})\b/g, "$1") // paths: just the file name
    .replace(/\p{Extended_Pictographic}/gu, "");
  if (english) {
    for (const [pattern, words] of SYMBOL_WORDS) t = t.replace(pattern, words);
    t = t.replace(/\b([\w-]+)\.(js|mjs|cjs|ts|py|php|html|css|json|md)\b/g, "$1 dot $2"); // hello.js → hello dot js
    t = t.replace(/(\d+)\.(\d+)/g, "$1 point $2");                                      // 1.5 → 1 point 5
  }
  t = t.replace(/[*_#>|"“”]/g, "").replace(/\s+/g, " ").trim();
  if (english) t = t.replace(/\d+/g, (digits) => numberToWords(Number(digits)));
  return t.slice(0, 500);
}

/** Splits clean text into sentences: tiny pieces are joined, long ones are cut at commas. At most 8. */
export function splitSentences(text, maxChars = 180) {
  const pieces = String(text).match(/[^.!?。！？]+[.!?。！？]*|[.!?。！？]+/g) ?? [];
  const sentences = [];
  // Japanese packs a whole sentence into few characters, so it gets a much smaller "too short" limit.
  const japanese = (s) => /[぀-ヿ一-鿿]/.test(s);
  for (const raw of pieces) {
    const piece = raw.trim();
    if (!piece) continue;
    const last = sentences.at(-1);
    const tooShort = (s, english, jp) => s.length < (japanese(s) ? jp : english);
    if (last && (tooShort(last, 25, 5) || tooShort(piece, 12, 3))) {
      sentences[sentences.length - 1] = `${last}${japanese(last) ? "" : " "}${piece}`;
      continue;
    }
    sentences.push(piece);
  }
  const result = [];
  // Cut a long piece at commas first; if a part is still too long, cut between words.
  const pack = (parts, joiner) => {
    let current = "";
    for (const part of parts) {
      if (current && (current + joiner + part).length > maxChars) {
        result.push(current.trim());
        current = "";
      }
      current = current ? `${current}${joiner}${part}` : part;
    }
    if (current.trim()) result.push(current.trim());
  };
  for (const sentence of sentences) {
    if (sentence.length <= maxChars) {
      result.push(sentence);
      continue;
    }
    for (const part of sentence.split(/(?<=[,、;:])\s*/)) {
      if (part.length <= maxChars) pack([part], " ");
      else pack(part.split(/\s+/), " ");
    }
  }
  return result.slice(0, 8);
}

/**
 * Makes speech one sentence at a time.
 * - synthesize(sentence, speed) → audio (a WAV Buffer)
 * - send(type, data): "speak-chunk" for each sentence, then "speak-chunks-done" with how many were sent
 * speak() returns false only if the FIRST sentence failed, so the caller can use another voice.
 */
export class SpeechPipeline {
  constructor({ synthesize, send }) {
    this.synthesize = synthesize;
    this.send = send;
    this.turn = 0;
  }

  async speak(text, { language = "english", speed = 1 } = {}) {
    const turn = ++this.turn;
    const sentences = splitSentences(prepareSpeechText(text, language));
    let sent = 0;
    for (let index = 0; index < sentences.length; index++) {
      let wav;
      try {
        wav = await this.synthesize(sentences[index], speed);
      } catch {
        if (index === 0) return false;
        break;
      }
      if (turn !== this.turn) return true; // something newer started: drop the rest
      this.send("speak-chunk", { turn, index, wav, text: sentences[index], full: text, speed });
      sent++;
    }
    if (turn === this.turn) this.send("speak-chunks-done", { turn, count: sent, full: text });
    return true;
  }

  /** Cancels whatever is being made. Pieces already sent are stopped by the window. */
  stop() {
    this.turn++;
  }
}
