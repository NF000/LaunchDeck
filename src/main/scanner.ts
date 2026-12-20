// 文件夹扫描：找出根目录下的项目候选。
import fs from "node:fs";
import path from "node:path";
import type { ScanCandidate } from "../shared/types";
import { detectPythonEnv } from "./environment";

/** 项目标志文件：命中任意一个即视为项目 */
const MARKERS = [
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "environment.yml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "CMakeLists.txt",
  ".git",
  "index.html",
  "app.py",
  "main.py",
];

/** 跳过的目录名（依赖/缓存/系统目录） */
const SKIP_DIRS = new Set([
  "node_modules", ".venv", "venv", "env", "__pycache__",
  "dist", "build", "target", ".git", ".idea", ".vscode",
  "out", "bin", "obj", "coverage", ".next", ".nuxt",
  "vendor", "site-packages", ".cache", "AppData",
]);

function markerOf(entryPath: string): string | null {
  for (const m of MARKERS) {
    try {
      if (fs.existsSync(path.join(entryPath, m))) return m;
    } catch {
      // 忽略无权限的目录
    }
  }
  return null;
}

async function makeCandidate(
  dir: string,
  marker: string,
  normalized: Set<string>,
): Promise<ScanCandidate> {
  return {
    path: dir,
    name: path.basename(dir),
    markers: [marker],
    env: await detectPythonEnv(dir),
    alreadyAdded: normalized.has(path.resolve(dir).toLowerCase()),
  };
}

function sortCandidates(list: ScanCandidate[]): ScanCandidate[] {
  // 已添加的排后面，其余按名字排
  return list.sort((a, b) => {
    if (a.alreadyAdded !== b.alreadyAdded) return a.alreadyAdded ? 1 : -1;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

/**
 * 扫描 rootPath 下的项目目录。
 * maxDepth=2：扫描根目录本身 + 一级子目录 + 二级子目录（常见的 projects/xxx 布局）。
 * includeRoot=true：若 rootPath 自身就是项目（拖进来的正是项目文件夹），也把它列为候选。
 */
export async function scanFolder(
  rootPath: string,
  existingPaths: string[],
  maxDepth = 2,
  includeRoot = false,
): Promise<ScanCandidate[]> {
  const results: ScanCandidate[] = [];
  if (!rootPath || !fs.existsSync(rootPath)) return results;

  const normalized = new Set(existingPaths.map((p) => path.resolve(p).toLowerCase()));

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    // 检查当前目录是否是项目
    const marker = markerOf(dir);
    if (marker && (depth > 0 || includeRoot)) {
      results.push(await makeCandidate(dir, marker, normalized));
      return; // 是项目就不再往里扫，避免把子模块也列出来
    }

    // 继续深入
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") && entry.name !== ".git") continue;
      if (SKIP_DIRS.has(entry.name)) continue;
      await walk(path.join(dir, entry.name), depth + 1);
    }
  };

  await walk(rootPath, 0);
  return sortCandidates(results);
}

/**
 * 批量扫描：接收多个文件夹路径（拖进窗口的场景）。
 * - 路径自身是项目 → 直接作为候选
 * - 路径是普通目录 → 扫描其下两层
 * - 拖进来的单个文件忽略
 * - 多条路径指向同一目录时自动去重
 */
export async function scanPaths(paths: string[], existingPaths: string[]): Promise<ScanCandidate[]> {
  const merged: ScanCandidate[] = [];
  const seen = new Set<string>();

  for (const raw of paths) {
    if (!raw) continue;
    try {
      const root = path.resolve(raw);
      if (!fs.statSync(root).isDirectory()) continue;
      // includeRoot=true：拖进来的文件夹本身就是项目时也能识别
      for (const c of await scanFolder(root, existingPaths, 2, true)) {
        const key = path.resolve(c.path).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(c);
      }
    } catch {
      // 路径不存在 / 无权限，跳过
    }
  }

  return sortCandidates(merged);
}
