// 启动方式自动探测：给项目根目录，推荐 command + workDir。
// 目标：用户配置时只填项目根，exe 在 dist 子目录等细节由探测代劳。
//
// 全部用 fs.promises 异步 I/O：前两轮只异步化了 Python 版本探测（M2），
// 漏了这块递归遍历。它曾是同步 readdirSync——批量扫描几十个项目时逐目录
// 阻塞主进程事件循环（实测单扫大目录 590ms、20 个 700ms），界面会冻结。
import fs from "node:fs";
import path from "node:path";
import type { LaunchDetection, LaunchSuggestion } from "../shared/types";

/** 递归找 exe 时跳过的目录（依赖/缓存/构建中间产物） */
const SKIP_DIRS = new Set([
  "node_modules", ".venv", "venv", "env", "__pycache__", ".git",
  "AppData", ".cache", "vendor", "site-packages", "target",
]);

/** 明确不是程序入口的 exe 名（安装器/卸载器/更新器/crashpad 等） */
const EXE_BLACKLIST = [
  "uninstall", "unins", "crashpad", "sqlite3", "ffmpeg", "node", "python",
  "7z", "upx", "vc_redist", "dotnet", "msiexec", "setup",
];

/** 目录权重：dist 下的 exe 优先，output/build 下的次选，其它再往后 */
function dirScore(relDir: string): number {
  const parts = relDir.toLowerCase().split(/[\\/]/);
  if (parts.includes("dist")) return 0;
  if (parts.includes("output") || parts.includes("build")) return 2;
  if (relDir === "." || relDir === "") return 1;
  return 1;
}

interface ExeHit {
  /** 相对项目根的目录，如 "dist" 或 "." */
  relDir: string;
  /** exe 文件名 */
  name: string;
  score: number;
  depth: number;
}

/** 递归收集 exe（限深度），返回按优先级排序的命中（异步，不阻塞事件循环） */
async function findExes(root: string, maxDepth = 4): Promise<ExeHit[]> {
  const hits: ExeHit[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    // 子目录并发递归：多个项目一起扫时显著快于逐个 await
    const subDirs: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        if (entry.name.startsWith(".")) continue;
        subDirs.push(path.join(dir, entry.name));
      } else if (entry.isFile() && /\.exe$/i.test(entry.name)) {
        const lower = entry.name.toLowerCase();
        if (EXE_BLACKLIST.some((b) => lower.includes(b))) continue;
        const abs = path.join(dir, entry.name);
        const relDir = path.relative(root, path.dirname(abs)) || ".";
        hits.push({
          relDir,
          name: entry.name,
          score: dirScore(relDir),
          depth,
        });
      }
    }
    await Promise.all(subDirs.map((d) => walk(d, depth + 1)));
  };
  await walk(root, 0);
  // 先按目录权重，再按深度（浅的优先），同名取第一个
  hits.sort((a, b) => a.score - b.score || a.depth - b.depth || a.name.localeCompare(b.name));
  const seen = new Set<string>();
  return hits.filter((h) => {
    const key = `${h.relDir}\\${h.name}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 读 package.json 的 scripts，挑出推荐命令（异步） */
async function readNpmScripts(root: string): Promise<string[]> {
  const pkgPath = path.join(root, "package.json");
  try {
    const text = await fs.promises.readFile(pkgPath, "utf-8");
    const pkg = JSON.parse(text);
    const scripts = pkg.scripts || {};
    const candidates: string[] = [];
    // 按优先级挑：dev > start > serve > build:desktop > 其它含 dev/server 的
    const order = ["dev", "start", "serve", "dev:desktop", "build", "preview"];
    for (const key of order) {
      if (typeof scripts[key] === "string") candidates.push(key);
    }
    return candidates.slice(0, 3);
  } catch {
    return [];
  }
}

/** 找根目录下的 python 入口文件（异步） */
async function findPythonEntries(root: string): Promise<string[]> {
  const entries = ["main.py", "app.py", "run.py", "server.py"];
  const found: string[] = [];
  await Promise.all(entries.map(async (e) => {
    try {
      await fs.promises.access(path.join(root, e));
      found.push(e);
    } catch {
      // 不存在，跳过
    }
  }));
  // access 并发完成顺序不定，按固定优先级排序保证结果稳定
  return entries.filter((e) => found.includes(e));
}

const suggestion = (
  label: string,
  command: string,
  workDir: string,
  reason: string,
  useDetectedEnv: boolean,
): LaunchSuggestion => ({ label, command, workDir, reason, useDetectedEnv });

/**
 * 探测项目根目录的启动方式（异步）。
 * 优先级：exe（dist 下）> npm dev > python 入口。
 * 全部作为候选返回，primary 是首选，alternatives 供用户切换。
 */
export async function detectLaunch(root: string): Promise<LaunchDetection> {
  const empty: LaunchDetection = { kind: "unknown", primary: null, alternatives: [] };
  if (!root) return empty;
  try {
    const st = await fs.promises.stat(root);
    if (!st.isDirectory()) return empty;
  } catch {
    return empty;
  }

  const suggestions: LaunchSuggestion[] = [];
  // exe 与 npm/python 探测互不依赖，并发跑
  const [exes, npmScripts, pyEntries] = await Promise.all([
    findExes(root),
    readNpmScripts(root),
    findPythonEntries(root),
  ]);

  // 1) exe：命令行用相对文件名，cwd 设为 exe 所在目录
  for (const exe of exes.slice(0, 4)) {
    const wd = exe.relDir === "." ? "." : exe.relDir;
    suggestions.push(suggestion(
      `启动 ${exe.name.replace(/\.exe$/i, "")}`,
      exe.name,
      wd,
      `找到 exe：${exe.relDir === "." ? "" : exe.relDir + "\\"}${exe.name}`,
      false,
    ));
  }

  // 2) npm scripts
  for (const script of npmScripts) {
    suggestions.push(suggestion(
      `npm run ${script}`,
      `npm run ${script}`,
      ".",
      `package.json scripts.${script}`,
      false,
    ));
  }

  // 3) python 入口：交给环境探测决定解释器
  for (const py of pyEntries) {
    suggestions.push(suggestion(
      `运行 ${py}`,
      `python ${py}`,
      ".",
      `找到 Python 入口：${py}`,
      true,
    ));
  }

  if (suggestions.length === 0) return empty;
  const kind: LaunchDetection["kind"] = exes.length > 0
    ? "exe"
    : npmScripts.length > 0
      ? "npm"
      : "python";
  return {
    kind,
    primary: suggestions[0],
    alternatives: suggestions.slice(1),
  };
}
