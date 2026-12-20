// preload 桥：用 contextBridge 安全暴露 API 给渲染进程。
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { LauncherAPI, Project, RunState, LogLine, Toast } from "./shared/types";

const api: LauncherAPI = {
  listProjects: () => ipcRenderer.invoke("projects:list"),
  saveProjects: (projects: Project[]) => ipcRenderer.invoke("projects:save", projects),
  detectEnv: (projectPath: string) => ipcRenderer.invoke("project:detectEnv", projectPath),
  detectLaunch: (projectPath: string) => ipcRenderer.invoke("project:detectLaunch", projectPath),
  allocatePorts: (count: number, used: number[]) =>
    ipcRenderer.invoke("ports:allocate", count, used),
  scanFolder: (rootPath: string) => ipcRenderer.invoke("folder:scan", rootPath),
  scanPaths: (paths: string[]) => ipcRenderer.invoke("folder:scanPaths", paths),
  // Electron 32+ 移除了 File.path，必须用 webUtils.getPathForFile 取本地路径
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  startProject: (projectId: string) => ipcRenderer.invoke("project:start", projectId),
  stopProject: (projectId: string) => ipcRenderer.invoke("project:stop", projectId),
  restartProject: (projectId: string) => ipcRenderer.invoke("project:restart", projectId),
  openFolder: (targetPath: string) => ipcRenderer.invoke("openFolder", targetPath),
  openUrl: (url: string) => ipcRenderer.invoke("openUrl", url),
  selectFolder: () => ipcRenderer.invoke("selectFolder"),
  quitApp: () => ipcRenderer.invoke("app:quit"),
  listLogs: (projectId: string) => ipcRenderer.invoke("logs:list", projectId),
  readLog: (projectId: string, date?: string) => ipcRenderer.invoke("logs:read", projectId, date),
  exportLogs: (projectId: string) => ipcRenderer.invoke("logs:export", projectId),
  openLogsDir: (projectId: string) => ipcRenderer.invoke("logs:openDir", projectId),
  getAutoLaunch: () => ipcRenderer.invoke("app:getAutoLaunch"),
  setAutoLaunch: (enabled: boolean) => ipcRenderer.invoke("app:setAutoLaunch", enabled),
  backupConfig: () => ipcRenderer.invoke("config:backup"),
  restoreConfig: () => ipcRenderer.invoke("config:restore"),
  onStateChanged: (callback: (states: RunState[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, states: RunState[]) => callback(states);
    ipcRenderer.on("state:changed", listener);
    return () => ipcRenderer.removeListener("state:changed", listener);
  },
  onLog: (callback: (line: LogLine) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, line: LogLine) => callback(line);
    ipcRenderer.on("log:append", listener);
    return () => ipcRenderer.removeListener("log:append", listener);
  },
  onToast: (callback: (toast: Toast) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, toast: Toast) => callback(toast);
    ipcRenderer.on("toast", listener);
    return () => ipcRenderer.removeListener("toast", listener);
  },
};

contextBridge.exposeInMainWorld("launcher", api);
