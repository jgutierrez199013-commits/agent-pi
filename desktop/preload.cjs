/**
 * Preload bridge.
 *
 * contextIsolation is on and nodeIntegration is off, so the renderer gets
 * exactly this surface and no access to Node. The renderer displays text
 * the agents produced, and the agents read the web — treating that text
 * as trusted inside a process that can require() anything would be the
 * whole security model gone.
 *
 * Two agents run at once, so every call names the agent it is for and
 * every event arrives carrying the agent it came from. The renderer keeps
 * one view per agent and routes on that field.
 */
const { contextBridge, ipcRenderer } = require("electron");

/** Subscribe to a main-process channel; returns an unsubscribe function. */
const on = (channel) => (fn) => {
  const h = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld("agentPi", {
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (next) => ipcRenderer.invoke("settings:set", next),

  // ------------------------------------------------------------- agents
  agents: () => ipcRenderer.invoke("agents:list"),
  send: (agent, text) => ipcRenderer.invoke("agent:send", { agent, text }),
  restart: (agent) => ipcRenderer.invoke("agent:restart", { agent }),
  restartAll: () => ipcRenderer.invoke("agent:restart", {}),
  transcript: (agent) => ipcRenderer.invoke("agent:transcript", { agent }),
  answerDialog: (agent, id, answer) => ipcRenderer.invoke("ui:answer", { agent, id, answer }),

  // ------------------------------------------------------- app-level bits
  notices: () => ipcRenderer.invoke("app:notices"),
  checkUpdates: () => ipcRenderer.invoke("app:checkUpdates"),
  openAgentFolder: () => ipcRenderer.invoke("app:openAgentFolder"),
  openRepo: () => ipcRenderer.invoke("app:openRepo"),

  // --------------------------------------------------------------- events
  onEvent: on("agent:event"),
  onStream: on("agent:stream"),
  onTool: on("agent:tool"),
  onBash: on("agent:bash"),
  onThinking: on("agent:thinking"),
  onDialog: on("agent:dialog"),
  onStatus: on("agent:status"),
  onRoster: on("agents:roster"),
  onNotice: on("app:notice"),
  onSettings: on("settings:changed"),
});
