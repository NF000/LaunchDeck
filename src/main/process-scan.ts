// 系统进程扫描：用于孤儿进程对账与单实例检测。
import { execFile, execFileSync } from "node:child_process";

export interface ScannedProcess {
  pid: number;
  ppid: number;
  name: string;
  commandLine: string;
  /** exe 的真实磁盘路径（WMI ExecutablePath），用于区分同名无关进程 */
  executablePath: string;
}

// 带上 ExecutablePath：单实例接管/孤儿对账时，光凭 exe 名匹配会误伤
// 系统里同名的无关进程（如另一个目录的同名 xxx.exe）。
const PS_SCRIPT =
  "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,ExecutablePath | ConvertTo-Json -Compress";

function parseProcessList(stdout: string): ScannedProcess[] {
  try {
    const data = JSON.parse(stdout || "[]");
    const arr = Array.isArray(data) ? data : [data];
    return arr.map((p: Record<string, unknown>) => ({
      pid: Number(p.ProcessId),
      ppid: Number(p.ParentProcessId),
      name: String(p.Name || ""),
      commandLine: String(p.CommandLine || ""),
      executablePath: String(p.ExecutablePath || ""),
    }));
  } catch {
    return [];
  }
}

/** 异步扫描系统所有进程（启动时对账用） */
export function listProcesses(): Promise<ScannedProcess[]> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PS_SCRIPT],
      { windowsHide: true, timeout: 10000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          // 降级告警而非静默吞掉：进程极多时输出可能超 buffer，或对账扫描失败。
          // 对账失败只是"这次没接管残留进程"，不影响启动器主功能，故不抛错。
          console.warn("[process-scan] 异步扫描进程失败，跳过本次对账:", error.message);
          resolve([]);
          return;
        }
        resolve(parseProcessList(stdout));
      },
    );
  });
}

/** 同步扫描系统所有进程（单实例秒退钩子用，必须同步返回判定） */
export function listProcessesSync(): ScannedProcess[] {
  try {
    const stdout = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PS_SCRIPT],
      { windowsHide: true, timeout: 8000, maxBuffer: 64 * 1024 * 1024, encoding: "utf-8" },
    );
    return parseProcessList(stdout);
  } catch (error) {
    console.warn("[process-scan] 同步扫描进程失败，跳过单实例判定:", (error as Error).message);
    return [];
  }
}

/** 从命令行提取首个 exe 的文件名（仅当第一个 token 以 .exe 结尾时返回） */
export function firstExeName(command: string | undefined): string | null {
  if (!command) return null;
  const token = command.trim().split(/\s+/)[0].replace(/^"|"$/g, "");
  if (!/\.exe$/i.test(token)) return null;
  // 去掉路径只留文件名，便于和 ScannedProcess.name 比较
  return token.split(/[\\/]/).pop() || null;
}

/** 取启动器自身及其所有祖先的 pid（含 electron 主进程链），对账时排除 */
export function selfPidChain(procs: ScannedProcess[]): Set<number> {
  const own = new Set<number>();
  let cur = process.pid;
  const guard = new Set<number>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    own.add(cur);
    const p = procs.find((x) => x.pid === cur);
    cur = p?.ppid || 0;
  }
  // 命令行含 ProjectLauncher 的（启动器自身各子进程）也排除
  for (const p of procs) {
    if (p.commandLine.toLowerCase().includes("projectlauncher")) own.add(p.pid);
  }
  return own;
}
