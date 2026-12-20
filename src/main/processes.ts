// 进程管理：启动命令、收集日志、按进程树停止。
import { spawn, execFile, type ChildProcess } from "node:child_process";
import type { LogLine, RunState, RunStatus } from "../shared/types";

interface ManagedProcess {
  projectId: string;
  actionId: string;
  /** 自己 spawn 的进程对象；接管外部进程时为空 */
  child?: ChildProcess;
  /** 进程 PID（spawn 与接管都有） */
  pid: number;
  startedAt: string;
  /** 主动标记：stopProject 触发的退出，exit 事件里不再判为失败 */
  stopping?: boolean;
  /** 接管标记：外部进程无 stdout/stderr/exit 事件，不需要这些监听 */
  adopted?: boolean;
}

type EmitState = (states: RunState[]) => void;
type EmitLog = (line: LogLine) => void;
/** 进程意外秒退时的钩子：返回 true 表示已接管（如单实例程序把活交给已有进程） */
type EarlyExitHook = (opts: {
  projectId: string;
  actionId: string;
  command: string;
  pid: number;
}) => boolean | void;

/**
 * 剔除宿主环境注入的 shim 变量，避免污染项目子进程。
 *
 * 背景：启动器若从 WorkBuddy/Claude Code 等工具的终端里拉起，会继承一整套
 * 注入变量——尤其 PYTHONPATH 指向 safe-delete 的 sitecustomize.py，它会拦截
 * os.remove/shutil.rmtree 并把删除转成回收站操作。这会让 Python 的 venv 创建
 * （ensurepip 清理临时目录）撞 WinError 5、Next.js 清 .next 被拦等问题，
 * 表现为"从启动器点卡片失败、自己开终端跑却成功"。
 *
 * 这里只删明确会注入 shim 的变量；用户在项目 envVars 里显式配置的同名键
 * 会在后面 `...opts.env` 覆盖回来，尊重手动配置。
 */
const SHIM_ENV_KEYS = [
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONSTARTUP",
  "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
  "CODEBUDDY_SAFE_DELETE_BULK_GUARD",
  "CODEBUDDY_SAFE_DELETE_SANDBOX",
  "CODEBUDDY_SAFE_DELETE_ENABLED",
  "CODEBUDDY_SAFE_DELETE_BIN_DIR",
  "CODEBUDDY_SAFE_DELETE_BULK_STATE_DIR",
  "CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED",
  "CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD",
  "CODEBUDDY_SAFE_DELETE_REPORT_PATH",
  "CODEBUDDY_SAFE_DELETE_EXCLUDED_PATHS",
  "CODEBUDDY_BROKERED_FS_HOOK_ENABLED",
];

function cleanSpawnEnv(opts?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SHIM_ENV_KEYS) delete env[key];
  return { ...env, ...opts };
}

/**
 * 自适应解码单行字节：优先 UTF-8，含非法 UTF-8 字节序列时回退 GB18030。
 * 中文 Windows 下 PyInstaller(console=False) 等程序把 stderr 编码锁成 GBK，
 * 注入 PYTHONUTF8/PYTHONIOENCODING 也改不动，只能在读取端兜底。
 */
export function decodeLogLine(buf: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buf);
    } catch {
      return buf.toString("utf8");
    }
  }
}

/**
 * 按换行符切分字节流后逐行解码。
 * 必须按完整行判断编码——一个中文字符的多字节序列可能被 chunk 边界切断，
 * 逐 chunk 解码会误判。末尾未换行的残留在 flush() 里输出。
 */
export class LogLineDecoder {
  private buffer = Buffer.alloc(0);
  constructor(private readonly onLine: (text: string) => void) {}

  push(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let nl: number;
    while ((nl = this.buffer.indexOf(0x0a)) !== -1) {
      let line = this.buffer.subarray(0, nl);
      this.buffer = this.buffer.subarray(nl + 1);
      if (line.length > 0 && line[line.length - 1] === 0x0d) {
        line = line.subarray(0, line.length - 1); // 去掉 \r
      }
      if (line.length > 0) this.onLine(decodeLogLine(line));
    }
  }

  flush(): void {
    if (this.buffer.length > 0) {
      this.onLine(decodeLogLine(this.buffer));
      this.buffer = Buffer.alloc(0);
    }
  }
}

export class ProcessManager {
  private processes = new Map<string, ManagedProcess>();
  private states = new Map<string, RunState>();
  private emitState: EmitState;
  private emitLog: EmitLog;
  private onEarlyExit?: EarlyExitHook;

  constructor(
    emitState: EmitState,
    emitLog: EmitLog,
    onEarlyExit?: EarlyExitHook,
  ) {
    this.emitState = emitState;
    this.emitLog = emitLog;
    this.onEarlyExit = onEarlyExit;
  }

  private getState(projectId: string): RunState {
    return this.states.get(projectId) || { projectId, status: "stopped" };
  }

  private setState(projectId: string, patch: Partial<RunState>): void {
    const next = { ...this.getState(projectId), ...patch };
    this.states.set(projectId, next);
    this.emitState([...this.states.values()]);
  }

  private log(projectId: string, actionId: string, stream: LogLine["stream"], text: string): void {
    this.emitLog({
      projectId,
      actionId,
      stream,
      text,
      time: new Date().toISOString(),
    });
  }

  /** 启动一个命令。cwd 固定为项目目录，与 CodeDeck 行为一致。 */
  startCommand(opts: {
    projectId: string;
    actionId: string;
    command: string;
    cwd: string;
    env?: NodeJS.ProcessEnv;
  }): void {
    const { projectId, actionId, command, cwd } = opts;
    if (this.processes.has(actionId)) {
      this.log(projectId, actionId, "system", "该命令已在运行");
      return;
    }

    const startedAt = new Date().toISOString();
    this.setState(projectId, { status: "starting", startedAt, message: undefined });

    let child: ChildProcess;
    try {
      // Windows 关键：不能用 detached:true。
      // libuv 会把 detached 映射成 DETACHED_PROCESS，而 Windows 官方规定
      // CREATE_NO_WINDOW 与 DETACHED_PROCESS 同用时会被忽略，于是 cmd 拉起的
      // python 等控制台程序会自己 AllocConsole 弹出可见黑窗。
      // 去掉 detached 后，windowsHide→CREATE_NO_WINDOW 生效，隐藏控制台被整棵
      // 子进程树继承，黑窗消失。停止仍用 taskkill /T /F 按 PID 杀树，不受影响。
      child = spawn(command, {
        cwd,
        shell: true,
        detached: false,
        windowsHide: true,
        env: cleanSpawnEnv(opts.env),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.log(projectId, actionId, "system", `[启动失败] ${msg}`);
      this.setState(projectId, { status: "failed", message: msg });
      return;
    }

    const pid = child.pid;
    if (!pid) {
      // spawn 没拿到 PID，无法管理，按失败处理
      this.log(projectId, actionId, "system", "[启动失败] 无法获取进程 PID");
      this.setState(projectId, { status: "failed", message: "无法获取进程 PID" });
      return;
    }
    this.processes.set(actionId, { projectId, actionId, child, pid, startedAt });

    // 启动成功判定：进程存活超过 800ms 即视为 running（秒退的交给 exit 处理）
    const started = setTimeout(() => {
      if (this.processes.has(actionId) && !child.killed && child.exitCode === null) {
        this.setState(projectId, {
          status: "running",
          pid: child.pid,
          startedAt,
        });
      }
    }, 800);

    const stdoutDecoder = new LogLineDecoder((text) =>
      this.log(projectId, actionId, "stdout", text),
    );
    const stderrDecoder = new LogLineDecoder((text) =>
      this.log(projectId, actionId, "stderr", text),
    );
    child.stdout?.on("data", (chunk: Buffer) => stdoutDecoder.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrDecoder.push(chunk));

    child.on("error", (error) => {
      clearTimeout(started);
      this.log(projectId, actionId, "system", `[错误] ${error.message}`);
      this.setState(projectId, { status: "failed", message: error.message });
      this.processes.delete(actionId);
    });

    child.on("exit", (code, signal) => {
      clearTimeout(started);
      // 输出末尾可能没有换行符，把缓冲区里的残留行也发出来
      stdoutDecoder.flush();
      stderrDecoder.flush();
      const managed = this.processes.get(actionId);
      // map 里已无此项：说明 stopProject 的 taskkill 回调已清理（强杀场景），
      // 状态已由 stopProject 处理，这里不再重复判定，避免把 code 1 误报失败。
      if (!managed) return;
      const wasStopping = managed.stopping === true;
      this.processes.delete(actionId);
      const stillRunning = [...this.processes.values()].some((p) => p.projectId === projectId);
      if (stillRunning) return; // 该项目还有其他命令在跑
      // 主动停止（taskkill 强杀常返回 code 1）：按正常停止处理，不报失败
      if (wasStopping || code === 0 || code === null) {
        this.setState(projectId, { status: "stopped", pid: undefined, message: undefined });
      } else {
        // 单实例程序（如 DefuSnap）检测到已有实例时会秒退，把活交给旧进程。
        // 给上层机会按进程名接管那个存活实例，接管成功就不报失败。
        const handled = this.onEarlyExit?.({ projectId, actionId, command, pid });
        if (handled === true) return; // 钩子已接管并设置了状态
        const msg = `进程退出，代码 ${code}${signal ? ` (${signal})` : ""}`;
        this.log(projectId, actionId, "system", `[失败] ${msg}`);
        this.setState(projectId, { status: "failed", pid: undefined, message: msg });
      }
    });
  }

  /**
   * 停止项目下的所有命令。Windows 用 taskkill /T /F 杀整棵进程树。
   * 返回 true 表示所有目标都停止成功；失败时保留 running/failed 状态，
   * 不再"发完命令就假装 stopped"（原来 taskkill 异步结果与 UI 状态脱节）。
   */
  async stopProject(projectId: string): Promise<boolean> {
    const targets = [...this.processes.values()].filter((p) => p.projectId === projectId);
    if (targets.length === 0) {
      this.setState(projectId, { status: "stopped", pid: undefined, message: undefined });
      return true;
    }
    this.setState(projectId, { status: "stopping" });

    const results = await Promise.all(
      targets.map((target) => this.stopOne(projectId, target)),
    );
    const allOk = results.every(Boolean);
    // 全部成功后才标记 stopped；失败时保留 running 让 UI 显示真实状态，
    // 用户能看出"没停掉"而非被误导。失败详情已由 stopOne 写入日志。
    if (allOk) {
      this.setState(projectId, { status: "stopped", pid: undefined, message: undefined });
    } else {
      const stillAlive = [...this.processes.values()].filter((p) => p.projectId === projectId).length;
      this.setState(projectId, {
        status: "running",
        message: `停止失败，仍有 ${stillAlive} 个进程存活，请查看日志`,
      });
    }
    return allOk;
  }

  /** 停止单个目标，返回是否成功；成功后从管理表移除 */
  private stopOne(projectId: string, target: ManagedProcess): Promise<boolean> {
    const pid = target.pid;
    // 标记主动停止：exit 事件据此跳过失败判定。成功清理前不删除 map，
    // 否则 exit 事件里拿不到标记。
    target.stopping = true;

    const finish = (ok: boolean, msg: string) => {
      this.log(projectId, target.actionId, "system", msg);
      if (ok) {
        // exit 事件随后到达时 map 里已无此项，重复 delete 无害。
        this.processes.delete(target.actionId);
      }
      // 失败时保留在 map，进程仍存活，UI 状态才能反映真实情况
      return ok;
    };

    if (process.platform !== "win32") {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try { target.child?.kill("SIGTERM"); } catch { /* 已退出 */ }
      }
      return Promise.resolve(finish(true, "进程组已发送 SIGTERM"));
    }

    // 接管的外部进程没有 exit 事件，等 taskkill 回执即可。
    // 关键：用 Promise 包住 execFile，await 真实结果，而不是发完命令就返回。
    return new Promise<boolean>((resolve) => {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], (error) => {
        if (!error) {
          resolve(finish(true, "进程树已停止"));
          return;
        }
        // taskkill 报错有两种语义，必须区分：
        //  1) 进程已不存在（error.code 128「没有找到进程」）——目标其实已停，
        //     若当失败处理会留下僵尸 PID 卡住管理表（hasRunning 永远 true、
        //     waitUntilStopped 永远超时、界面假"运行中"）。
        //  2) 真的杀不掉（权限/异常）——保留 map 让 UI 反映真实状态。
        // 用 kill(pid,0) 复核：ESRCH=进程已死→按成功清理；EPERM/存活=真失败。
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch (e) {
          alive = (e as NodeJS.ErrnoException).code === "EPERM";
        }
        if (!alive) {
          resolve(finish(true, `[停止复核] PID ${pid} 已不存在，按已停止处理`));
        } else {
          resolve(finish(false, `[停止失败] ${error.message}`));
        }
      });
    });
  }

  /**
   * 接管一个已存在的系统进程（启动器重启后发现的项目残留进程）。
   * 接管后能照常停止；但因为没有 spawn 的 child，拿不到 stdout/stderr。
   */
  adoptProcess(opts: {
    projectId: string;
    actionId: string;
    pid: number;
    startedAt?: string;
    reason?: string;
  }): void {
    const { projectId, actionId, pid } = opts;
    if (this.processes.has(actionId)) return;
    const startedAt = opts.startedAt || new Date().toISOString();
    this.processes.set(actionId, {
      projectId, actionId, pid, startedAt, adopted: true,
    });
    this.setState(projectId, { status: "running", pid, startedAt, message: undefined });
    if (opts.reason) this.log(projectId, actionId, "system", opts.reason);
  }

  /** 某 pid 是否已被本项目管理（对账/单实例判活时避免重复接管） */
  hasManagedPid(pid: number): boolean {
    return [...this.processes.values()].some((p) => p.pid === pid);
  }

  /** 等待项目下所有进程退出；全部退出返回 true，超时返回 false */
  async waitUntilStopped(projectId: string, timeoutMs = 5000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.hasRunning(projectId)) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return true;
  }

  /**
   * 停止那些「不在 keepIds 里」的运行中项目。
   * 用于恢复配置：旧配置里正在跑、但新配置中已不存在的项目，必须一并停掉，
   * 否则它仍在后台运行，界面却换成新列表，用户失去停止入口（只能退出程序）。
   * 新配置里仍存在的项目（id 相同）保留运行，不打断用户正在用的服务。
   */
  async stopProjectsNotIn(keepIds: Set<string>): Promise<boolean> {
    const runningIds = [...new Set([...this.processes.values()].map((p) => p.projectId))];
    const staleIds = runningIds.filter((id) => !keepIds.has(id));
    if (staleIds.length === 0) return true;
    const results = await Promise.all(staleIds.map((id) => this.stopProject(id)));
    return results.every(Boolean);
  }

  /** 应用退出时兜底清理所有子进程（退出场景不等待回执，杀命令发出即可） */
  stopAll(): void {
    const ids = new Set([...this.processes.values()].map((p) => p.projectId));
    for (const id of ids) void this.stopProject(id);
  }

  /** 标记项目为失败（用于启动前路径校验等非 spawn 场景） */
  markFailed(projectId: string, message: string): void {
    this.setState(projectId, {
      status: "failed",
      pid: undefined,
      message,
    });
  }

  getStates(): RunState[] {
    return [...this.states.values()];
  }

  hasRunning(projectId: string): boolean {
    return [...this.processes.values()].some((p) => p.projectId === projectId);
  }
}
