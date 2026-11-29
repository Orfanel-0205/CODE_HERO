// Used by cleanup.e2e.mjs: a window test that crashes right after the window opens, without calling quit().
// Arguments: <info file to write> <DevTools port>.
import fs from "node:fs";

import { launchApp } from "../cdp.mjs";

const app = await launchApp({ env: { MENTOR_OLLAMA_URL: "http://127.0.0.1:9", MENTOR_NO_BRIDGE: "1" }, port: Number(process.argv[3]) });
fs.writeFileSync(process.argv[2], JSON.stringify({ logDir: app.logDir, pid: app.pid }));
throw new Error("deliberate crash right after launch (cleanup.e2e.mjs)");
