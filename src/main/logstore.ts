// 日志落盘：把主进程收到的每一行日志按「项目 / 日期」写入文件，
// 提供按日期列举、读取、导出能力。渲染进程只保留最近 500 行内存，
// 落盘后可以回看历史、导出排查问题。
import fs from "node:fs";
import path from "node:path";
import { LOGS_DIR } from "./config";
import type { LogLine } from "../shared/types";

/** 把 projectId / 日期等收敛成安全的文件名片段 */
function safeName(s: string): string {
  return s.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "unknown";
}

/** 从 ISO 时间取本地日期 YYYY-MM-DD（跨天日志按本地日切分） */
function dateKey(time: string): string {
  const d = time ? new Date(time) : new Date();
  if (isNaN(d.getTime())) return "unknown";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function projectDir(projectId: string): string {
  return path.join(LOGS_DIR, safeName(projectId));
}

function logFilePath(projectId: string, date: string): string {
  return path.join(projectDir(projectId), `${safeName(date)}.log`);
}

/** 单行落盘格式：完整时间戳 + 流 + 正文，便于回看和导出 */
function formatLine(line: LogLine): string {
  const time = line.time || new Date().toISOString();
  return `[${time}] [${line.stream}] ${line.text}`;
}

/** 追加一行日志到对应项目当天的文件。写失败只告警，绝不影响主流程。 */
export function appendLog(line: LogLine): void {
  try {
    const dir = projectDir(line.projectId);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(logFilePath(line.projectId, dateKey(line.time)), formatLine(line) + "\n", "utf-8");
  } catch (error) {
    console.warn("[logstore] 写入日志失败:", error);
  }
}

export interface LogFileInfo {
  date: string;
  bytes: number;
}

/** 列出某项目已有日志的日期（新→旧） */
export function listLogFiles(projectId: string): LogFileInfo[] {
  try {
    const dir = projectDir(projectId);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith(".log"))
      .map((f) => ({
        date: f.slice(0, -4),
        bytes: fs.statSync(path.join(dir, f)).size,
      }))
      .sort((a, b) => b.date.localeCompare(a.date));
  } catch {
    return [];
  }
}

/** 读取某项目某天的日志文本（date 省略则读当天） */
export function readLogFile(projectId: string, date?: string): string {
  try {
    const key = date || dateKey(new Date().toISOString());
    const file = logFilePath(projectId, key);
    if (!fs.existsSync(file)) return "";
    return fs.readFileSync(file, "utf-8");
  } catch {
    return "";
  }
}

/** 读取某项目全部日志（按日期升序拼成一个文本），用于导出 */
export function readAllLogs(projectId: string): string {
  const files = listLogFiles(projectId).slice().sort((a, b) => a.date.localeCompare(b.date));
  return files.map((f) => readLogFile(projectId, f.date)).join("");
}

/** 日志目录在本地磁盘上的路径（渲染端可用 openFolder 打开） */
export function logsDirFor(projectId: string): string {
  return projectDir(projectId);
}
