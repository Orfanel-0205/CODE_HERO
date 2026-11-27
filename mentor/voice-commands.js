// Spoken commands, recognized by plain code (no AI). Only a WHOLE short sentence counts as a command,
// so a real question like "why should I stop the loop?" is never mistaken for "stop".

import { CONCEPTS } from "./curriculum.js";

const COMMANDS = [
  { action: "stop", label: "Stop", phrases: ["stop", "stop talking", "be quiet", "quiet", "cancel", "never mind"] },
  { action: "pause", label: "Pause", phrases: ["pause", "wait", "hold on"] },
  { action: "resume", label: "Resume", phrases: ["resume", "continue", "go on", "keep going"] },
  { action: "moreHelp", label: "More help", phrases: ["more help", "hint", "give me a hint", "another hint", "help", "help me", "i'm stuck", "i am stuck"] },
  { action: "runTests", label: "Run tests", phrases: ["run tests", "run the tests", "run my tests", "test it", "test my code"] },
  { action: "next", label: "Next", phrases: ["next", "next step", "go to the next step"] },
  { action: "back", label: "Back", phrases: ["back", "go back", "previous", "previous step"] },
  { action: "checkStep", label: "Check my step", phrases: ["check my step", "check my code", "check it", "is this step done", "is this right"] },
  { action: "review", label: "Review", phrases: ["review", "review my code", "review this", "review it"] },
  { action: "fullReview", label: "Full review", phrases: ["full review", "engineering review", "senior review"] },
  { action: "look", label: "Look at my screen", phrases: ["look", "look at my screen", "what do you see"] },
  { action: "debug", label: "Debug", phrases: ["debug", "debug this", "debug it", "debug with me", "help me debug"] },
  // Phase 4.5: Code with me
  { action: "code:fix", label: "Fix my code", phrases: ["fix this", "fix it", "fix my code", "fix it for me", "fix this for me"] },
  { action: "code:write", label: "Write it", phrases: ["write it", "write this", "write it for me", "write this for me", "write the code", "write it anyway"] },
  { action: "code:tests", label: "Write tests", phrases: ["write tests", "write the tests", "write tests for this", "write tests for me", "write some tests"] },
  { action: "code:step", label: "Build this step", phrases: ["write this step", "write the step", "write the next step", "write this step for me", "build this step", "build the next step", "build it"] },
  { action: "git:check", label: "Commit coach", phrases: ["commit coach", "help me commit", "suggest a commit message", "what should i commit", "check git"] },
  { action: "code:accept", label: "Accept", phrases: ["accept", "accept it", "apply it", "apply", "yes apply it", "apply the change", "accept the change"] },
  { action: "code:reject", label: "Reject", phrases: ["reject", "reject it", "no thanks", "don't apply it", "reject the change"] },
  { action: "code:hint", label: "Hint first", phrases: ["hint first", "give me a hint first"] },
  { action: "mode:teach", label: "Teach mode", phrases: ["teach mode"] },
  { action: "mode:pair", label: "Pair mode", phrases: ["pair mode", "let's pair"] },
  { action: "mode:review", label: "Review mode", phrases: ["review mode"] },
];

/** "Kiritan, run the tests please." → "run the tests" */
export function normalizeUtterance(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(hey |ok |okay )?kiritan /, "")
    .replace(/^(please |can you |could you )+/, "")
    .replace(/( please| now| for me)+$/, "")
    .trim();
}

/** Returns { action, label } for a spoken command, or null when it's a normal question. */
export function parseVoiceCommand(text) {
  const said = normalizeUtterance(text);
  if (!said) return null;
  for (const command of COMMANDS) {
    if (command.phrases.includes(said)) return { action: command.action, label: command.label };
  }
  return null;
}

/** Phrases that help the Windows recognizer hear commands correctly (plus "teach me <concept>"). */
export function commandPhrases() {
  const teach = CONCEPTS.flatMap((c) => [c.name.replace(/\s*\(.*\)$/, "").toLowerCase(), ...c.aliases.filter((a) => /^[a-z ]+$/.test(a))])
    .map((topic) => `teach me ${topic}`);
  return [...new Set([...COMMANDS.flatMap((c) => c.phrases), ...teach])];
}
