/**
 * Preload bridge.
 *
 * contextIsolation is on and nodeIntegration is off, so the renderer gets
 * exactly this surface and no access to Node. The renderer displays text
 * the agent produced, and the agent reads the web — treating that text as
 * trusted inside a process that can require() anything would be the
 * whole security model gone.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("agentPi", {
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (next) => ipcRenderer.invoke("settings:set", next),
  send: (text) => ipcRenderer.invoke("agent:send", text),
  restart: () => ipcRenderer.invoke("agent:restart"),
  status: () => ipcRenderer.invoke("agent:status"),
  transcript: () => ipcRenderer.invoke("agent:transcript"),
  checkUpdates: () => ipcRenderer.invoke("app:checkUpdates"),
  openAgentFolder: () => ipcRenderer.invoke("app:openAgentFolder"),
  openRepo: () => ipcRenderer.invoke("app:openRepo"),
  onEvent: (fn) => {
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on("agent:event", h);
    return () => ipcRenderer.removeListener("agent:event", h);
  },
  onStream: (fn) => {
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on("agent:stream", h);
    return () => ipcRenderer.removeListener("agent:stream", h);
  },
  onTool: (fn) => {
    const h = (_e, p) => fn(p);
    ipcRenderer.on("agent:tool", h);
    return () => ipcRenderer.removeListener("agent:tool", h);
  },
  onBash: (fn) => {
    const h = (_e, p) => fn(p);
    ipcRenderer.on("agent:bash", h);
    return () => ipcRenderer.removeListener("agent:bash", h);
  },
  onThinking: (fn) => {
    const h = (_e, p) => fn(p);
    ipcRenderer.on("agent:thinking", h);
    return () => ipcRenderer.removeListener("agent:thinking", h);
  },
  onDialog: (fn) => {
    const h = (_e, p) => fn(p);
    ipcRenderer.on("agent:dialog", h);
    return () => ipcRenderer.removeListener("agent:dialog", h);
  },
  answerDialog: (id, answer) => ipcRenderer.invoke("ui:answer", { id, answer }),
  onStatus: (fn) => {
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on("agent:status", h);
    return () => ipcRenderer.removeListener("agent:status", h);
  },
  onSettings: (fn) => {
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on("settings:changed", h);
    return () => ipcRenderer.removeListener("settings:changed", h);
  },
});
