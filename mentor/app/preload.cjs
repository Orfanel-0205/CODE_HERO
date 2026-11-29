// The safe bridge between the window (renderer.js) and the main process (main.js).
// The window can only do the things listed here. It can't touch your files directly.

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mentor", {
  init: () => ipcRenderer.invoke("mentor:init"),
  // options.general: true only when you marked THIS question "general, no code" (M1 Step 3)
  ask: (question, options) => ipcRenderer.invoke("mentor:ask", question, options),
  previewRoute: (question, options) => ipcRenderer.invoke("mentor:preview-route", question, options),
  review: () => ipcRenderer.invoke("mentor:review"),
  fullReview: () => ipcRenderer.invoke("mentor:full-review"),
  look: () => ipcRenderer.invoke("mentor:look"),
  explainProblem: () => ipcRenderer.invoke("mentor:explain-problem"),
  diagnostics: () => ipcRenderer.invoke("mentor:diagnostics"), // voice engine device + power source (facts only)
  teach: (action, payload) => ipcRenderer.invoke("mentor:teach", action, payload),
  code: (action, payload) => ipcRenderer.invoke("mentor:code", action, payload),
  plan: (action, payload) => ipcRenderer.invoke("mentor:plan", action, payload),
  gitCoach: () => ipcRenderer.invoke("mentor:git"),
  explainLive: (item) => ipcRenderer.invoke("mentor:explain-live", item),
  voiceInput: (wav) => ipcRenderer.invoke("mentor:voice-input", wav),
  setSpeechSpeed: (value) => ipcRenderer.invoke("mentor:speech-speed", value),
  stop: () => ipcRenderer.invoke("mentor:stop"),
  toggleMode: () => ipcRenderer.invoke("mentor:mode"),
  toggleReviewMode: () => ipcRenderer.invoke("mentor:review-mode"),
  toggleWatch: () => ipcRenderer.invoke("mentor:watch"),
  toggleLanguage: () => ipcRenderer.invoke("mentor:language"),
  toggleVoice: () => ipcRenderer.invoke("mentor:voice"),
  stopTalking: () => ipcRenderer.send("mentor:stop-talking"),
  setClickThrough: (ignore) => ipcRenderer.send("mentor:click-through", ignore),
  quit: () => ipcRenderer.send("mentor:quit"),
  onEvent: (callback) => ipcRenderer.on("mentor:event", (_event, type, data) => callback(type, data)),
});
