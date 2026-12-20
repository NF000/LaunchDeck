// 配置持久化：projects.json 放在启动器自己目录下
import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import type { Project } from "../shared/types";
import { validateProjects } from "./security";

// 开发期 app.getAppPath() 是项目根；打包后是 resources/app.asar，
// 所以数据目录用 exe 所在目录（打包后）或项目根（开发期），保证可写。
function dataDir(): string {
  if (app.isPackaged) {
    return path.dirname(app.getPath("exe"));
  }
  return app.getAppPath();
}

export const CONFIG_PATH = path.join(dataDir(), "projects.json");
export const WINDOW_STATE_PATH = path.join(dataDir(), "window-state.json");
/** 日志落盘目录及备份目录（按项目分文件） */
export const LOGS_DIR = path.join(dataDir(), "logs");
export const BACKUP_DIR = path.join(dataDir(), "backups");

const DEFAULT_PROJECTS: Project[] = [];

export function loadProjects(): Project[] {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return DEFAULT_PROJECTS;
    const raw = fs.readFileSync(CONFIG_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    // 结构校验：与 config:restore 用同一套规则。配置文件可能被手工改坏、
    // 半截写入或损坏，直接 as Project[] 会让渲染进程在 p.actions.some 等处
    // 抛错白屏。校验失败时把坏文件改名留存，便于用户排查/找回，再返回空列表。
    const validated = validateProjects(parsed);
    if (!validated.ok) {
      console.error(`[config] projects.json 校验失败：${validated.error}`);
      quarantineBadConfig(raw);
      return DEFAULT_PROJECTS;
    }
    return validated.projects;
  } catch (error) {
    console.error("[config] 读取 projects.json 失败:", error);
    // JSON 解析异常同样 quarantine，避免下次启动继续踩同一个坏文件
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        quarantineBadConfig(fs.readFileSync(CONFIG_PATH, "utf-8"));
      }
    } catch { /* 隔离失败不影响主流程 */ }
    return DEFAULT_PROJECTS;
  }
}

/** 把校验失败的配置文件改名留存（不删除），避免每次启动都加载到坏文件 */
function quarantineBadConfig(raw: string): void {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const badPath = path.join(dataDir(), `projects.corrupt-${stamp}.json`);
    fs.writeFileSync(badPath, raw, "utf-8");
    console.warn(`[config] 坏配置已留存为 ${path.basename(badPath)}，启动器将以空列表运行`);
  } catch (error) {
    console.warn("[config] 留存坏配置失败:", error);
  }
}

export function saveProjects(projects: Project[]): void {
  try {
    const tmp = CONFIG_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(projects, null, 2), "utf-8");
    fs.renameSync(tmp, CONFIG_PATH);
  } catch (error) {
    console.error("[config] 写入 projects.json 失败:", error);
    throw error;
  }
}

export interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export function loadWindowState(): WindowState | null {
  try {
    if (!fs.existsSync(WINDOW_STATE_PATH)) return null;
    return JSON.parse(fs.readFileSync(WINDOW_STATE_PATH, "utf-8")) as WindowState;
  } catch {
    return null;
  }
}

export function saveWindowState(state: WindowState): void {
  try {
    fs.writeFileSync(WINDOW_STATE_PATH, JSON.stringify(state, null, 2), "utf-8");
  } catch (error) {
    console.error("[config] 写入 window-state.json 失败:", error);
  }
}
