// IPC 处理器：把渲染进程的请求转到主进程能力上。
import { ipcMain, dialog, shell, BrowserWindow, app } from "electron";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import type {
  Project, ProjectAction, RunState, LogLine, Toast, EnvVar, ScanCandidate, PythonEnv,
} from "../shared/types";
import { loadProjects, saveProjects } from "./config";
import { detectPythonEnv, applyEnvToCommand } from "./environment";
import { ProcessManager } from "./processes";
import { scanFolder, scanPaths } from "./scanner";
import { detectLaunch } from "./launch-detect";
import { allocatePorts } from "./ports";
import { listProcesses, listProcessesSync, firstExeName, selfPidChain, type ScannedProcess } from "./process-scan";
import { isSafeExternalUrl, normalizeExternalUrl } from "./security";
import { appendLog } from "./logstore";
import { registerExtraIpc } from "./ipc-extras";
import { setCleanupHandler, setSaveBeforeQuitHandler, setTrayController, refreshTrayMenu } from "./index";

type Send = (channel: string, payload: unknown) => void;

/** 路径规范化：统一斜杠、小写、去尾斜杠，用于比较 */
const normPath = (s: string): string =>
  s.replace(/\//g, "\\").toLowerCase().replace(/\\+$/, "");

/**
 * 判断一个进程是否真的来自某项目：exe 真实路径需落在项目根目录下。
 * 光凭 exe 名匹配会误伤系统里同名的无关进程（如另一个目录的 cmd.exe、
 * 或同名工具），加这层路径校验把误接管面收窄。
 */
function exeBelongsToProject(proc: ScannedProcess, projectPath: string): boolean {
  if (!proc.executablePath || !projectPath) return false;
  const exe = normPath(proc.executablePath);
  const root = normPath(projectPath);
  return exe === root || exe.startsWith(root + "\\");
}

/** 等待 TCP 端口就绪（最多 timeoutMs） */
function waitForPort(port: number, timeoutMs = 15000): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const tryOnce = () => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      const done = (ok: boolean) => {
        socket.destroy();
        if (ok) resolve(true);
        else if (Date.now() >= deadline) resolve(false);
        else setTimeout(tryOnce, 400);
      };
      socket.setTimeout(800);
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
      socket.once("timeout", () => done(false));
    };
    tryOnce();
  });
}

/**
 * 计算命令动作的工作目录：项目根 + action.workDir（相对）。
 * workDir 为空或 "." 时就是项目根；绝对路径原样返回。
 */
function resolveWorkDir(projectPath: string, workDir: string | undefined): string {
  if (!workDir || workDir === ".") return projectPath;
  if (path.isAbsolute(workDir)) return workDir;
  return path.resolve(projectPath, workDir);
}

function envVarsToObject(vars: EnvVar[] | undefined): NodeJS.ProcessEnv {
  const obj: NodeJS.ProcessEnv = {};
  if (!vars) return obj;
  for (const v of vars) {
    const key = v.key?.trim();
    if (key) obj[key] = v.value ?? "";
  }
  return obj;
}

export function registerIpc(getWindow: () => BrowserWindow | null, send: Send): void {
  let projects = loadProjects();
  // 所有日志统一走这里：既推给界面，也落盘，保证内存清空后仍能回看/导出。
  const pushLog = (line: LogLine) => {
    appendLog(line);
    send("log:append", line);
  };

  const pm = new ProcessManager(
    (states: RunState[]) => send("state:changed", states),
    (line: LogLine) => pushLog(line),
    // 单实例程序秒退钩子：进程异常退出时，检查系统里是否有同名 exe 存活，
    // 有则视为"把活交给了已有实例"，接管它并标记运行中，不报失败。
    ({ projectId, actionId, command, pid }) => {
      const exeName = firstExeName(command);
      if (!exeName) return false; // 非 exe 命令（python/npm 等）不做此判断
      const procs = listProcessesSync();
      const own = selfPidChain(procs);
      // 同名还不够：必须 exe 真实路径落在项目目录内，避免误接管系统里同名进程
      const projectPath = projects.find((p) => p.id === projectId)?.path || "";
      const alive = procs.find(
        (p) =>
          p.name.toLowerCase() === exeName.toLowerCase() &&
          p.pid !== pid &&
          !own.has(p.pid) &&
          !pm.hasManagedPid(p.pid) &&
          exeBelongsToProject(p, projectPath),
      );
      if (!alive) return false;
      pm.adoptProcess({
        projectId,
        actionId,
        pid: alive.pid,
        reason: `[单实例] 检测到已有实例 (PID ${alive.pid})，已接管`,
      });
      toast("程序已在运行，已接管现有实例", "success");
      return true;
    },
  );

  // 注入退出清理：before-quit 时杀掉所有子进程
  setCleanupHandler(() => pm.stopAll());
  // 注入退出前保存：before-quit 时把当前内存中的项目配置落盘。
  // 这样托盘右键退出和界面退出按钮都会先保存配置；点 X 隐藏到托盘不触发 before-quit，不会保存。
  setSaveBeforeQuitHandler(() => {
    try {
      saveProjects(projects);
    } catch (error) {
      console.error("[ipc] 退出前保存配置失败:", error);
    }
  });

  const toast = (text: string, type: Toast["type"] = "info") => {
    send("toast", { text, type } satisfies Toast);
  };

  /** dialog 的父窗口；主窗口在生命周期内一直存在（close 只是隐藏） */
  const parentWindow = (): BrowserWindow => getWindow()!;

  /** 启动项目的核心逻辑（start / restart 共用） */
  const doStart = async (projectId: string) => {
    const project = projects.find((p) => p.id === projectId);
    if (!project) {
      toast("项目不存在", "error");
      return;
    }
    if (pm.hasRunning(projectId)) {
      toast("该项目已在运行", "info");
      return;
    }

    // 路径校验：文件夹被删/改名时给出明确提示
    if (!project.path || !fs.existsSync(project.path)) {
      const msg = `项目文件夹不存在：${project.path || "(空路径)"}`;
      toast("项目文件夹不存在，请编辑路径", "error");
      pushLog({
        projectId, actionId: "system", stream: "system", text: `[启动失败] ${msg}`, time: new Date().toISOString(),
      } satisfies LogLine);
      pm.markFailed(projectId, msg);
      return;
    }

    // 每次启动前重新探测环境，避免项目环境变化后用的是旧缓存。
    // 但探测不到时（type=none）保留手动配置的环境：项目外部 conda 环境
    // （如 musicdl 的 github 环境，项目内无 .venv / environment.yml）探测不到，
    // 不能被 none 覆盖，否则命令会用系统 python 跑，依赖全丢。
    const detected = await detectPythonEnv(project.path);
    const env: PythonEnv =
      detected.type === "none" && project.env?.pythonPath
        ? project.env
        : detected;
    project.env = env;
    saveProjects(projects);

    const customEnv = envVarsToObject(project.envVars);
    // 自动分配的端口注入 PORT 环境变量，让服务真的监听这个端口。
    // 用户手动配了 PORT 时以手动为准（不覆盖）。
    if (project.port && !customEnv.PORT) {
      customEnv.PORT = String(project.port);
    }

    // 按顺序执行动作
    for (const action of project.actions) {
      if (!action) continue;
      switch (action.kind) {
        case "command": {
          const command = action.command?.trim();
          if (!command) break;
          if (action.delayMs && action.delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, action.delayMs));
          }
          const finalCommand = action.useDetectedEnv
            ? applyEnvToCommand(command, env)
            : command;
          pm.startCommand({
            projectId,
            actionId: action.id,
            command: finalCommand,
            cwd: resolveWorkDir(project.path, action.workDir),
            env: customEnv,
          });
          toast(`已启动：${action.label || command}`, "success");
          break;
        }
        case "url": {
          if (!action.url) break;
          // URL 协议白名单：挡住 file:/cmd:/javascript: 等，避免打开任意本地资源
          if (!isSafeExternalUrl(action.url)) {
            const msg = `已拒绝不安全的 URL：${action.url}`;
            toast(msg, "error");
            pushLog({
              projectId, actionId: action.id, stream: "system",
              text: `[拒绝] ${msg}（仅允许 http/https）`, time: new Date().toISOString(),
            } satisfies LogLine);
            break;
          }
          // 等待端口就绪再打开浏览器（比固定 delay 可靠）
          const waitPort = action.waitForPort || project.port;
          if (waitPort && waitPort > 0) {
            const ok = await waitForPort(waitPort, 15000);
            if (!ok) {
              toast(`等待端口 ${waitPort} 超时，仍尝试打开`, "error");
            }
          } else if (action.delayMs && action.delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, action.delayMs));
          }
          // 用规范化后的 URL 打开：校验与打开同一个字符串，避免畸形 URL 的边界行为
          const safeUrl = normalizeExternalUrl(action.url)!;
          await shell.openExternal(safeUrl);
          toast(`已打开：${safeUrl}`, "info");
          break;
        }
        case "folder": {
          await shell.openPath(project.path);
          toast("已打开项目文件夹", "info");
          break;
        }
      }
    }

    project.lastUsed = new Date().toISOString();
    saveProjects(projects);
  };

  ipcMain.handle("projects:list", () => projects);

  ipcMain.handle("projects:save", (_event, next: Project[]) => {
    // 双写保护：渲染进程持有的是启动时的 projects 快照，它保存时可能把
    // 主进程在 doStart 里刚写入的动态字段（lastUsed / env 探测结果）覆盖回旧值。
    // 按 id 合并：配置字段以渲染进程为准，动态字段保留主进程侧的当前值。
    const merged = next.map((incoming) => {
      const current = projects.find((p) => p.id === incoming.id);
      if (!current) return incoming; // 新增项目，原样接受
      // 路径没变时 env 沿用主进程缓存（探测是确定性的，两边结果一致）；
      // 路径变了说明用户改过目录，用渲染进程对新路径的探测结果。
      const keepEnv = current.path === incoming.path &&
        current.env && current.env.type !== "none";
      return {
        ...incoming,
        lastUsed: current.lastUsed ?? incoming.lastUsed,
        env: keepEnv ? current.env : incoming.env,
      };
    });
    projects = merged;
    saveProjects(projects);
    refreshTrayMenu();
  });

  ipcMain.handle("project:detectEnv", async (_event, projectPath: string) => {
    return await detectPythonEnv(projectPath);
  });

  // 探测项目根目录的启动方式（exe / npm / python），供添加/导入时自动填 command + workDir
  ipcMain.handle("project:detectLaunch", async (_event, projectPath: string) => {
    return await detectLaunch(projectPath);
  });

  // 分配冷门空闲端口（保存项目前由渲染进程调用）
  ipcMain.handle("ports:allocate", async (_event, count: number, used: number[]) => {
    return allocatePorts(count, used);
  });

  /** 给扫描候选附上启动方式探测结果，供导入时一键带入默认配置（并发探测，不阻塞主进程） */
  const withLaunch = async (candidates: ScanCandidate[]): Promise<ScanCandidate[]> =>
    Promise.all(candidates.map(async (c) => ({ ...c, launch: await detectLaunch(c.path) })));

  ipcMain.handle("folder:scan", async (_event, rootPath: string) => {
    const candidates: ScanCandidate[] = await scanFolder(
      rootPath,
      projects.map((p) => p.path),
    );
    return await withLaunch(candidates);
  });

  // 批量扫描：拖进窗口的多个文件夹
  ipcMain.handle("folder:scanPaths", async (_event, paths: string[]) => {
    if (!Array.isArray(paths)) return [];
    return await withLaunch(await scanPaths(paths, projects.map((p) => p.path)));
  });

  ipcMain.handle("project:start", async (_event, projectId: string) => {
    await doStart(projectId);
  });

  ipcMain.handle("project:stop", async (_event, projectId: string) => {
    const ok = await pm.stopProject(projectId);
    toast(ok ? "进程已停止" : "停止失败，部分进程仍在运行，请查看日志", ok ? "success" : "error");
  });

  ipcMain.handle("project:restart", async (_event, projectId: string) => {
    // stopProject 返回 false 表示至少有一个进程没停掉（保留在管理表里）。
    // 此时绝不能继续 doStart——它开头 hasRunning 检查会直接 return，
    // 结果就是"什么都没重启"却弹"已重启"的假成功。必须如实中止。
    const stopOk = await pm.stopProject(projectId);
    if (!stopOk) {
      // 再给异步 taskkill 一点时间收尾，避免个别进程晚了几十毫秒退出被误判失败
      const settled = await pm.waitUntilStopped(projectId, 3000);
      if (!settled) {
        pushLog({
          projectId, actionId: "system", stream: "system",
          text: "[重启中止] 旧进程未能停止，已取消重启，请点「停止」重试或查看日志",
          time: new Date().toISOString(),
        } satisfies LogLine);
        toast("重启失败：旧进程未能停止，已取消", "error");
        return;
      }
    }
    await doStart(projectId);
    toast("已重启", "success");
  });

  ipcMain.handle("openFolder", async (_event, targetPath: string) => {
    await shell.openPath(targetPath);
  });

  ipcMain.handle("openUrl", async (_event, url: string) => {
    const safeUrl = normalizeExternalUrl(url);
    if (!safeUrl) {
      toast("已拒绝不安全的链接（仅支持 http/https）", "error");
      return;
    }
    await shell.openExternal(safeUrl);
  });

  ipcMain.handle("selectFolder", async () => {
    const win = getWindow();
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ["openDirectory"],
      title: "选择文件夹",
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });

  ipcMain.handle("app:quit", () => {
    app.quit();
  });

  // 日志/自启/配置备份恢复三组 handler 已按职责拆到 ipc-extras.ts，
  // 共享状态（projects / toast / 窗口 / 托盘）通过 context 显式传入。
  registerExtraIpc({
    send,
    toast,
    parentWindow,
    getProjects: () => projects,
    setProjects: (next) => { projects = next; saveProjects(next); },
    refreshTrayMenu,
    // 恢复配置前先停掉「新配置里已不存在」的运行中项目，避免孤儿进程
    stopStaleProjects: (next) =>
      pm.stopProjectsNotIn(new Set(next.map((p) => p.id))),
  });

  // 托盘：注入启动/列表能力，让托盘菜单可直接快捷启动项目
  setTrayController({
    getProjects: () => projects,
    startProject: (id: string) => { void doStart(id); },
  });

  // 初始化时把已有状态推给界面
  setImmediate(() => send("state:changed", pm.getStates()));

  // 孤儿进程对账：启动器重启后，之前拉起的项目进程可能还活着。
  // 扫描系统进程，命令行含项目 path 的视为该项目残留进程，接管进管理，
  // 让界面显示真实状态，且点停止能杀掉它们。
  void (async () => {
    const procs = await listProcesses();
    if (procs.length === 0) return;
    const own = selfPidChain(procs);
    const norm = (s: string) => s.replace(/\//g, "\\").toLowerCase();
    for (const project of projects) {
      if (!project.path || pm.hasRunning(project.id)) continue;
      const projectPath = norm(project.path);
      // 该项目配置的 exe 名（相对路径启动的 exe 命令行不含完整 path，需按进程名匹配）
      const exeNames = project.actions
        .map((a) => firstExeName(a.command))
        .filter((n): n is string => !!n)
        .map((n) => n.toLowerCase());
      const matches = procs.filter((p) => {
        if (own.has(p.pid) || pm.hasManagedPid(p.pid)) return false;
        // 规则1：命令行含项目完整路径（python/node 等绝对路径启动）
        if (p.commandLine && norm(p.commandLine).includes(projectPath)) return true;
        // 规则2：进程名等于项目配置的 exe 名，且 exe 真实路径在项目目录内。
        // 只按名字匹配会误接管系统里同名无关进程（如另一目录下的同名 exe）。
        if (exeNames.length && exeNames.includes(p.name.toLowerCase()) &&
            exeBelongsToProject(p, project.path)) return true;
        return false;
      });
      if (matches.length === 0) continue;
      // 按 ppid 建树，只接管「根节点」：ppid 不在匹配集内的进程。
      // 一个项目常匹配到 cmd 外壳 + 实际服务 + 孙进程，taskkill /T /F 杀整棵
      // 子树，所以接管根即可覆盖全家；原来的 matches[last] 只是数组顺序，
      // 跟父子关系无关，会接管错对象或漏掉真服务进程。
      const matchPids = new Set(matches.map((p) => p.pid));
      const roots = matches.filter((p) => !matchPids.has(p.ppid));
      for (const root of roots) {
        pm.adoptProcess({
          projectId: project.id,
          actionId: `adopt-${project.id}-${root.pid}`,
          pid: root.pid,
          reason: `[对账] 接管已运行的进程 (PID ${root.pid}, ${root.name})，共匹配 ${matches.length} 个进程 / ${roots.length} 棵树`,
        });
      }
    }
  })();
}
