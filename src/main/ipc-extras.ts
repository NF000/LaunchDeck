// IPC 辅助 handler：日志落盘/历史/导出、开机自启、配置备份/恢复。
// 从 ipc.ts 拆出，按职责分组；共享状态通过 context 显式传入，避免隐式闭包耦合。
import { ipcMain, dialog, shell, BrowserWindow, app } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { Project, ConfigResult, AutoLaunchResult, Toast } from "../shared/types";
import { CONFIG_PATH, BACKUP_DIR, saveProjects } from "./config";
import { validateProjects } from "./security";
import { appendLog, listLogFiles, readLogFile, readAllLogs, logsDirFor } from "./logstore";

type Send = (channel: string, payload: unknown) => void;

export interface IpcExtrasContext {
  send: Send;
  toast: (text: string, type?: Toast["type"]) => void;
  parentWindow: () => BrowserWindow;
  getProjects: () => Project[];
  /** 替换当前项目列表并立即落盘 */
  setProjects: (next: Project[]) => void;
  refreshTrayMenu: () => void;
  /** 恢复配置前停掉「新配置里已不存在」的运行中项目，返回是否全部停止成功 */
  stopStaleProjects: (next: Project[]) => Promise<boolean>;
}

/** 把落盘日志同时推给界面（供外部复用，保持与 ipc.ts 的 pushLog 同源） */
export function registerExtraIpc(ctx: IpcExtrasContext): void {
  const { send, toast, parentWindow, getProjects, setProjects, refreshTrayMenu, stopStaleProjects } = ctx;
  void send; // 保留在 context 中供后续扩展；当前三组 handler 不需要主动推送

  // ---------- 日志落盘 / 历史 / 导出 ----------
  ipcMain.handle("logs:list", (_event, projectId: string) => listLogFiles(projectId));

  ipcMain.handle("logs:read", (_event, projectId: string, date?: string) =>
    readLogFile(projectId, date));

  ipcMain.handle("logs:export", async (_event, projectId: string): Promise<ConfigResult> => {
    try {
      const project = getProjects().find((p) => p.id === projectId);
      const safeLabel = (project?.name || projectId).replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, "_");
      const result = await dialog.showSaveDialog(parentWindow(), {
        title: "导出日志",
        defaultPath: path.join(app.getPath("documents"), `${safeLabel}-日志.txt`),
        filters: [{ name: "文本文件", extensions: ["txt", "log"] }],
      });
      if (result.canceled || !result.filePath) return { ok: false };
      fs.writeFileSync(result.filePath, readAllLogs(projectId), "utf-8");
      toast("日志已导出", "success");
      return { ok: true, path: result.filePath };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      toast(`导出日志失败：${msg}`, "error");
      return { ok: false, error: msg };
    }
  });

  ipcMain.handle("logs:openDir", async (_event, projectId: string) => {
    await shell.openPath(logsDirFor(projectId));
  });

  // ---------- 开机自启 ----------
  ipcMain.handle("app:getAutoLaunch", (): AutoLaunchResult => {
    const settings = app.getLoginItemSettings();
    return { enabled: settings.openAtLogin };
  });

  ipcMain.handle("app:setAutoLaunch", (_event, enabled: boolean): AutoLaunchResult => {
    try {
      // Windows 下用 exe 路径 + 参数；开发模式传进程路径与工作目录，保证自启后能起来。
      const options: Electron.Settings = { openAtLogin: enabled };
      if (process.platform === "win32") {
        options.args = app.isPackaged ? [] : [app.getAppPath()];
      }
      app.setLoginItemSettings(options);
      return { enabled: app.getLoginItemSettings().openAtLogin };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { enabled: app.getLoginItemSettings().openAtLogin, error: msg };
    }
  });

  // ---------- 配置备份 / 恢复 ----------
  ipcMain.handle("config:backup", async (): Promise<ConfigResult> => {
    try {
      if (!fs.existsSync(CONFIG_PATH)) return { ok: false, error: "配置文件不存在" };
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const result = await dialog.showSaveDialog(parentWindow(), {
        title: "备份配置",
        defaultPath: path.join(app.getPath("documents"), `project-launcher-配置-${stamp}.json`),
        filters: [{ name: "JSON 配置", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath) return { ok: false };
      fs.copyFileSync(CONFIG_PATH, result.filePath);
      toast("配置已备份", "success");
      return { ok: true, path: result.filePath };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      toast(`备份失败：${msg}`, "error");
      return { ok: false, error: msg };
    }
  });

  ipcMain.handle("config:restore", async (): Promise<ConfigResult> => {
    try {
      const result = await dialog.showOpenDialog(parentWindow(), {
        title: "恢复配置",
        properties: ["openFile"],
        filters: [{ name: "JSON 配置", extensions: ["json"] }],
      });
      if (result.canceled || result.filePaths.length === 0) return { ok: false };
      const file = result.filePaths[0];
      const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
      // 结构校验：拒绝畸形字段与非法 url 协议，避免崩溃与恶意配置入口
      const validated = validateProjects(parsed);
      if (!validated.ok) return { ok: false, error: validated.error };
      // 恢复前先把当前配置留一份自动备份，避免误恢复后无法回退
      if (fs.existsSync(CONFIG_PATH)) {
        if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        fs.copyFileSync(CONFIG_PATH, path.join(BACKUP_DIR, `auto-${stamp}.json`));
      }
      // 停掉「新配置里已不存在」的运行中项目：否则它还在后台跑，界面却换成
      // 新列表，用户失去停止入口，只能退出程序。新配置里仍存在的项目保留。
      const stopped = await stopStaleProjects(validated.projects);
      setProjects(validated.projects);
      refreshTrayMenu();
      // 恢复后渲染进程通过 listProjects 自行刷新（见 renderer 的 btnRestore）。
      toast(
        stopped
          ? `配置已恢复：${validated.projects.length} 个项目`
          : `配置已恢复，但部分旧进程未能停止，请查看日志`,
        stopped ? "success" : "error",
      );
      return { ok: true, path: file };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      toast(`恢复失败：${msg}`, "error");
      return { ok: false, error: msg };
    }
  });
}
