// 安全校验：恢复配置的结构校验 + 外链协议白名单。
// 背景：config:restore 会读入任意 JSON 文件并直接作为 Project[] 使用，
// 而 command 字段最终经 shell:true 执行、url 经 shell.openExternal 打开。
// 不做结构校验的话，一份损坏/恶意的配置要么让界面崩溃，要么成为低门槛的
// 命令执行入口。这里在入口处把字段类型与取值范围卡死。
import type { Project, ProjectAction, EnvVar, PythonEnv } from "../shared/types";

export type ValidationResult =
  | { ok: true; projects: Project[] }
  | { ok: false; error: string };

const isNonEmptyString = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;

const isString = (v: unknown): v is string => typeof v === "string";

/** 端口号：0 表示不注入，1-65535 合法 */
const isPort = (v: unknown): boolean =>
  v === undefined ||
  (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 65535);

/**
 * 外链白名单 + 规范化：本地工具只需 http/https，挡住 file: / cmd: / javascript: 等。
 *
 * 不只是返回 boolean，而是返回规范化后的 href 供 shell.openExternal 使用。
 * 原因：WHATWG URL 会静默吞掉首尾空白、内嵌控制字符、单斜杠/反斜杠等畸形写法
 * （如 "http://a.com\ncmd.exe" -> "http://acmd.exe/"）。若校验用原始串、
 * 打开也用原始串，二者可能不一致。这里：
 *   1) 首尾空白 / 控制字符直接拒绝（畸形输入没必要兼容）；
 *   2) 协议必须 http/https；
 *   3) 返回 parsed.href——打开的一定是校验过的规范化地址。
 */
export function normalizeExternalUrl(url: string): string | null {
  if (!isNonEmptyString(url)) return null;
  // 首尾空白或含控制字符：拒绝，避免"校验的和打开的不是同一个字符串"
  if (url !== url.trim() || /[\u0000-\u001F\u007F]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** 外链协议白名单（布尔形式，供配置校验等只关心合法性的场景） */
export function isSafeExternalUrl(url: string): boolean {
  return normalizeExternalUrl(url) !== null;
}

function validateAction(raw: unknown, index: number, projectName: string): ProjectAction {
  if (!raw || typeof raw !== "object") {
    throw new Error(`项目「${projectName}」第 ${index + 1} 个动作不是对象`);
  }
  const a = raw as Record<string, unknown>;
  if (!isNonEmptyString(a.id)) {
    throw new Error(`项目「${projectName}」第 ${index + 1} 个动作缺少 id`);
  }
  if (a.kind !== "command" && a.kind !== "url" && a.kind !== "folder") {
    throw new Error(`项目「${projectName}」动作 ${a.id} 的 kind 非法（只能是 command/url/folder）`);
  }
  // command 必须有非空命令；url 必须有合法 http/https 地址
  if (a.kind === "command" && !isNonEmptyString(a.command)) {
    throw new Error(`项目「${projectName}」命令动作 ${a.id} 缺少 command`);
  }
  if (a.kind === "url") {
    if (!isNonEmptyString(a.url)) {
      throw new Error(`项目「${projectName}」URL 动作 ${a.id} 缺少 url`);
    }
    if (!isSafeExternalUrl(a.url)) {
      throw new Error(`项目「${projectName}」URL 动作 ${a.id} 使用了不允许的协议（仅支持 http/https）`);
    }
  }
  if (a.label !== undefined && !isString(a.label)) {
    throw new Error(`项目「${projectName}」动作 ${a.id} 的 label 必须是字符串`);
  }
  if (a.workDir !== undefined && !isString(a.workDir)) {
    throw new Error(`项目「${projectName}」动作 ${a.id} 的 workDir 必须是字符串`);
  }
  if (a.delayMs !== undefined && (typeof a.delayMs !== "number" || a.delayMs < 0)) {
    throw new Error(`项目「${projectName}」动作 ${a.id} 的 delayMs 必须是非负数`);
  }
  if (a.waitForPort !== undefined && !isPort(a.waitForPort)) {
    throw new Error(`项目「${projectName}」动作 ${a.id} 的 waitForPort 必须是 0-65535 的整数`);
  }
  if (a.useDetectedEnv !== undefined && typeof a.useDetectedEnv !== "boolean") {
    throw new Error(`项目「${projectName}」动作 ${a.id} 的 useDetectedEnv 必须是布尔值`);
  }
  return a as unknown as ProjectAction;
}

function validateEnv(raw: unknown, projectName: string): PythonEnv | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object") {
    throw new Error(`项目「${projectName}」的 env 不是对象`);
  }
  const e = raw as Record<string, unknown>;
  if (!["venv", "conda", "system", "none"].includes(String(e.type))) {
    throw new Error(`项目「${projectName}」的 env.type 非法`);
  }
  if (!isString(e.pythonPath) || !isString(e.scriptsDir) || !isString(e.label)) {
    throw new Error(`项目「${projectName}」的 env 字段必须是字符串`);
  }
  return e as unknown as PythonEnv;
}

function validateEnvVars(raw: unknown, projectName: string): EnvVar[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`项目「${projectName}」的 envVars 必须是数组`);
  }
  for (const v of raw) {
    if (!v || typeof v !== "object" || !isString((v as EnvVar).key) || !isString((v as EnvVar).value)) {
      throw new Error(`项目「${projectName}」的 envVars 每项必须是 {key, value} 字符串`);
    }
  }
  return raw as EnvVar[];
}

function validateProject(raw: unknown, index: number): Project {
  if (!raw || typeof raw !== "object") {
    throw new Error(`第 ${index + 1} 个项目不是对象`);
  }
  const p = raw as Record<string, unknown>;
  if (!isNonEmptyString(p.id)) throw new Error(`第 ${index + 1} 个项目缺少 id`);
  if (!isNonEmptyString(p.name)) throw new Error(`第 ${index + 1} 个项目缺少 name`);
  if (!isNonEmptyString(p.path)) throw new Error(`项目「${p.name}」缺少 path`);
  if (!Array.isArray(p.actions)) throw new Error(`项目「${p.name}」的 actions 必须是数组`);
  if (!isPort(p.port)) throw new Error(`项目「${p.name}」的 port 必须是 0-65535 的整数`);
  if (p.favorite !== undefined && typeof p.favorite !== "boolean") {
    throw new Error(`项目「${p.name}」的 favorite 必须是布尔值`);
  }
  if (p.lastUsed !== undefined && !isString(p.lastUsed)) {
    throw new Error(`项目「${p.name}」的 lastUsed 必须是字符串`);
  }

  const actions = (p.actions as unknown[]).map((a, i) => validateAction(a, i, String(p.name)));
  const env = validateEnv(p.env, String(p.name));
  const envVars = validateEnvVars(p.envVars, String(p.name));

  return {
    ...p,
    id: p.id,
    name: p.name,
    path: p.path,
    actions,
    ...(env !== undefined ? { env } : {}),
    ...(envVars !== undefined ? { envVars } : {}),
  } as Project;
}

/**
 * 校验恢复的配置文件：合法返回规范化后的 Project[]，非法返回第一条错误原因。
 * 只做结构/类型校验，不判断 path 是否真实存在（用户可能在别处备份了配置）。
 */
export function validateProjects(input: unknown): ValidationResult {
  if (!Array.isArray(input)) return { ok: false, error: "不是有效的项目配置数组" };
  try {
    const projects = input.map((p, i) => validateProject(p, i));
    return { ok: true, projects };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `配置校验失败：${msg}` };
  }
}
