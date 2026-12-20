// Python 环境探测：venv 优先，conda 次之，都不中则退回系统 python。
// 核心原则：不用 conda activate（Electron 的 shell 加载不到 conda 函数），
// 直接用探测到的 python.exe 绝对路径，稳定可靠。
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type { PythonEnv } from "../shared/types";

const IS_WIN = process.platform === "win32";
// venv 的 python 在 Scripts/ 下
const VENV_PY_REL = IS_WIN
  ? path.join("Scripts", "python.exe")
  : path.join("bin", "python");
// conda 环境的 python 在环境根目录（不在 Scripts/ 下）
const CONDA_PY_REL = IS_WIN ? "python.exe" : "python";

function exists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/**
 * 解释器路径 -> 版本结果的缓存（存 Promise 而非结果，顺带合并并发的重复探测）。
 * 探测是确定性的：同一个 python.exe 路径结果不会变，没必要每次都起一个进程。
 * 批量扫描几十个项目时，重复的解释器（尤其 conda base）只付一次 exec 成本。
 */
const versionCache = new Map<string, Promise<string>>();

/** 从解释器路径推断版本，用于展示，如 "Python 3.14"（异步，不阻塞主进程） */
function describeVersion(pythonPath: string): Promise<string> {
  const cached = versionCache.get(pythonPath);
  if (cached) return cached;
  const task = new Promise<string>((resolve) => {
    execFile(
      pythonPath,
      ["-c", "import sys;print(f'{sys.version_info.major}.{sys.version_info.minor}')"],
      { timeout: 3000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          // 失败不写缓存：首次可能因冷启动慢/Defender 锁超时，永久缓存空结果
          // 会让界面一直显示不出版本号。删掉本次的 Promise，下次探测重试。
          versionCache.delete(pythonPath);
          resolve("");
          return;
        }
        const out = String(stdout).trim();
        resolve(out ? `Python ${out}` : "");
      },
    );
  });
  versionCache.set(pythonPath, task);
  return task;
}

/** 探测项目内的 venv：.venv / venv / env 三种常见目录名 */
async function detectVenv(projectPath: string): Promise<PythonEnv | null> {
  for (const dir of [".venv", "venv", "env"]) {
    const pythonPath = path.join(projectPath, dir, VENV_PY_REL);
    if (!exists(pythonPath)) continue;
    const version = await describeVersion(pythonPath);
    return {
      type: "venv",
      pythonPath,
      scriptsDir: path.dirname(pythonPath),
      label: `${dir}${version ? ` (${version})` : ""}`,
    };
  }
  return null;
}

/** 找 conda 的安装根目录（base），按优先级尝试 */
function findCondaBase(): string | null {
  // 1. 环境变量 CONDA_EXE：<base>/condabin/conda.bat 或 <base>/bin/conda
  const condaExe = process.env.CONDA_EXE;
  if (condaExe && exists(condaExe)) {
    const dir = path.dirname(condaExe);
    const base = path.basename(dir).toLowerCase() === "condabin"
      ? path.dirname(dir)
      : path.dirname(path.dirname(dir));
    if (exists(path.join(base, "envs"))) return base;
  }

  // 2. 常见安装位置
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const candidates = [
    "D:/software/miniconda3",
    "D:/software/anaconda3",
    "D:/miniconda3",
    "C:/miniconda3",
    path.join(home, "miniconda3"),
    path.join(home, "anaconda3"),
    path.join(home, "scoop", "apps", "miniconda3", "current"),
  ];
  for (const c of candidates) {
    if (exists(path.join(c, "envs"))) return c;
  }
  return null;
}

/** 从 environment.yml 解析 conda 环境名 */
function readCondaEnvName(projectPath: string): string | null {
  for (const file of ["environment.yml", "environment.yaml"]) {
    const full = path.join(projectPath, file);
    if (!exists(full)) continue;
    try {
      const text = fs.readFileSync(full, "utf-8");
      const match = text.match(/^\s*name:\s*["']?([^\s"'#]+)/m);
      if (match) return match[1];
    } catch {
      // 读取失败就跳过
    }
  }
  return null;
}

/** 探测 conda 环境：项目声明的环境名 -> conda envs 下的 python.exe */
async function detectConda(projectPath: string): Promise<PythonEnv | null> {
  const envName = readCondaEnvName(projectPath);
  if (!envName) return null;
  const base = findCondaBase();
  if (!base) return null;

  // base 环境特殊：python.exe 在 base 根目录
  const envRoot = envName === "base" ? base : path.join(base, "envs", envName);
  const pythonPath = path.join(envRoot, CONDA_PY_REL);
  if (!exists(pythonPath)) return null;

  // conda 环境的可执行工具在环境的 Scripts/ 下
  const scriptsDir = IS_WIN
    ? path.join(envRoot, "Scripts")
    : path.join(envRoot, "bin");
  const version = await describeVersion(pythonPath);
  return {
    type: "conda",
    pythonPath,
    scriptsDir,
    label: `conda: ${envName}${version ? ` (${version})` : ""}`,
  };
}

/** 主入口：探测项目 Python 环境（异步，版本探测不阻塞主进程） */
export async function detectPythonEnv(projectPath: string): Promise<PythonEnv> {
  if (!projectPath || !exists(projectPath)) {
    return { type: "none", pythonPath: "", scriptsDir: "", label: "未探测" };
  }
  const venv = await detectVenv(projectPath);
  if (venv) return venv;
  const conda = await detectConda(projectPath);
  if (conda) return conda;
  return { type: "none", pythonPath: "", scriptsDir: "", label: "未探测到 Python 环境" };
}

/**
 * 把命令里的「解释器」替换为探测到的绝对路径，并在前面加 PATH 前缀。
 * 例：python app.py -> "D:\...\.venv\Scripts\python.exe" app.py
 *     uvicorn app:app -> set "PATH=...\Scripts;%PATH%" && uvicorn app:app
 */
export function applyEnvToCommand(command: string, env: PythonEnv): string {
  if (env.type === "none" || !env.pythonPath) return command;
  const trimmed = command.trim();
  // 匹配 python / python3 / python3.11 / py（ Windows 下可带 .exe），
  // 后跟空白与脚本参数。旧正则只认 python3?，识别不了带小版本号的解释器。
  const interpreterMatch = trimmed.match(/^(python(?:\d(?:\.\d+)?)?|py)(\.exe)?\s+(.*)$/i);
  if (interpreterMatch) {
    const rest = interpreterMatch[3];
    return `"${env.pythonPath}" ${rest}`;
  }
  // 非 python 开头（如 uvicorn / pytest）：前置 PATH，让环境里的 Scripts 工具可用
  if (env.scriptsDir) {
    return `set "PATH=${env.scriptsDir};%PATH%" && ${command}`;
  }
  return command;
}
