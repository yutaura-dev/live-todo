import { contextBridge, ipcRenderer } from "electron";
import type { LiveTodoApi } from "../shared/api.js";
import { CHANNELS } from "../shared/channels.js";

// renderer に渡すのは、この API だけ（ipcRenderer そのものは渡さない）
const api: LiveTodoApi = {
  command: (command) => ipcRenderer.invoke(CHANNELS.command, command),
  board: () => ipcRenderer.invoke(CHANNELS.query, { _tag: "Board" }),
  task: (id) => ipcRenderer.invoke(CHANNELS.query, { _tag: "Task", id }),
  aiSettings: () => ipcRenderer.invoke(CHANNELS.query, { _tag: "AiSettings" }),
  aiCosts: (period) => ipcRenderer.invoke(CHANNELS.query, { _tag: "AiCosts", period }),
  syncRuns: () => ipcRenderer.invoke(CHANNELS.query, { _tag: "SyncRuns" }),
  configureAi: (command) => ipcRenderer.invoke(CHANNELS.ai, command),
  inbox: () => ipcRenderer.invoke(CHANNELS.inbox, null),
  inboxCommand: (command) => ipcRenderer.invoke(CHANNELS.inbox, command),
  account: (command) => ipcRenderer.invoke(CHANNELS.account, command),
  recurring: (command) => ipcRenderer.invoke(CHANNELS.recurring, command),
  onChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(CHANNELS.changed, handler);
    return () => ipcRenderer.removeListener(CHANNELS.changed, handler);
  },
};

contextBridge.exposeInMainWorld("liveTodo", api);
