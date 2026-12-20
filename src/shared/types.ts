// 主进程与渲染进程共用的类型定义

export type PythonEnvType = "venv" | "conda" | "system" | "none";

/** 探测到的 Python 环境 */
export interface PythonEnv {
  type: PythonEnvType;
  /** python.exe 绝对路径；type=none 时为空 */
  pythonPath: string;
  /** 环境里 Scripts 目录（用于前置 PATH），可为空 */
  scriptsDir: string;
  /** 展示文案，如 ".venv (Python 3.14)" / "conda: github" */
  label: string;
}

export type ActionKind = "command" | "url" | "folder";

/** 一个启动动作：命令 / 打开网页 / 打开文件夹 */
export interface ProjectAction {
  id: string;
  kind: ActionKind;
  label: string;
  command?: string;
  /** 命令的工作目录，相对项目 path；空或 "." 表示项目根。用于 exe 在 dist 子目录的场景 */
  workDir?: string;
  url?: string;
  /** 组合启动时，本动作执行前的延迟毫秒数 */
  delayMs?: number;
  /** 命令是否使用探测到的 Python 环境解释器 */
  useDetectedEnv?: boolean;
  /** url 动作：打开前等待该端口就绪（填端口号，如 3000；不是秒数），0 或不填则不等待 */
  waitForPort?: number;
}

/** 自定义环境变量，一行一个 KEY=VALUE */
export interface EnvVar {
  key: string;
  value: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  /** 启动时按顺序执行的动作 */
  actions: ProjectAction[];
  /** 探测到的环境（缓存，启动前会重新探测） */
  env?: PythonEnv;
  port?: number;
  favorite?: boolean;
  lastUsed?: string;
  /** 自定义环境变量，注入到所有命令 */
  envVars?: EnvVar[];
}

/** 扫描文件夹得到的候选项目 */
export interface ScanCandidate {
  path: string;
  name: string;
  /** 识别到的标志，如 package.json / .git / pyproject.toml */
  markers: string[];
  env: PythonEnv;
  alreadyAdded: boolean;
  /** 自动探测到的启动方式（供导入时一键带入默认配置） */
  launch?: LaunchDetection;
}

/** 自动探测到的一个启动方式建议 */
export interface LaunchSuggestion {
  /** command 动作标签 */
  label: string;
  /** 要执行的命令（相对路径，cwd 由 workDir 控制） */
  command: string;
  /** 工作目录，相对项目根；"." 表示根 */
  workDir: string;
  /** 探测依据的可读说明，如 "找到 exe: dist/xxx.exe" */
  reason: string;
  /** 是否建议用探测到的 Python 环境执行 */
  useDetectedEnv: boolean;
}

/** 启动方式探测结果 */
export interface LaunchDetection {
  /** 探测到的项目类型 */
  kind: "exe" | "npm" | "python" | "unknown";
  /** 首选建议（自动填入用） */
  primary: LaunchSuggestion | null;
  /** 其它候选（多入口时供选择） */
  alternatives: LaunchSuggestion[];
}

export type RunStatus = "stopped" | "starting" | "running" | "failed" | "stopping";

export interface RunState {
  projectId: string;
  status: RunStatus;
  pid?: number;
  message?: string;
  startedAt?: string;
}

export interface LogLine {
  projectId: string;
  actionId: string;
  stream: "stdout" | "stderr" | "system";
  text: string;
  time: string;
}

export interface Toast {
  text: string;
  type: "info" | "success" | "error";
}

/** 落盘日志的文件信息（用于历史日志回看 / 导出） */
export interface LogFileInfo {
  date: string;
  bytes: number;
}

/** 开机自启设置结果 */
export interface AutoLaunchResult {
  enabled: boolean;
  /** 设置失败时的原因（如被安全软件拦截） */
  error?: string;
}

/** 配置备份 / 恢复结果 */
export interface ConfigResult {
  ok: boolean;
  path?: string;
  error?: string;
}

/** 渲染进程通过 preload 暴露的 API */
export interface LauncherAPI {
  listProjects(): Promise<Project[]>;
  saveProjects(projects: Project[]): Promise<void>;
  detectEnv(projectPath: string): Promise<PythonEnv>;
  /** 探测项目根目录的启动方式（exe / npm / python），返回推荐 command + workDir */
  detectLaunch(projectPath: string): Promise<LaunchDetection>;
  /** 分配 count 个冷门空闲端口，避开 used 中已占用的端口 */
  allocatePorts(count: number, used: number[]): Promise<number[]>;
  scanFolder(rootPath: string): Promise<ScanCandidate[]>;
  /** 批量扫描多个文件夹（拖进窗口的场景） */
  scanPaths(paths: string[]): Promise<ScanCandidate[]>;
  /** 从拖入的 File 取本地磁盘路径（Electron 32+ 用 webUtils 替代 File.path） */
  getPathForFile(file: File): string;
  startProject(projectId: string): Promise<void>;
  stopProject(projectId: string): Promise<void>;
  restartProject(projectId: string): Promise<void>;
  openFolder(targetPath: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  selectFolder(): Promise<string | null>;
  quitApp(): Promise<void>;
  /** 列出某项目已落盘的日志文件（日期 + 字节数） */
  listLogs(projectId: string): Promise<LogFileInfo[]>;
  /** 读取某项目某天的日志文本；date 省略读当天 */
  readLog(projectId: string, date?: string): Promise<string>;
  /** 把某项目全部日志导出到用户选择的文件 */
  exportLogs(projectId: string): Promise<ConfigResult>;
  /** 打开某项目的日志目录 */
  openLogsDir(projectId: string): Promise<void>;
  /** 查询开机自启状态 */
  getAutoLaunch(): Promise<AutoLaunchResult>;
  /** 设置开机自启 */
  setAutoLaunch(enabled: boolean): Promise<AutoLaunchResult>;
  /** 备份当前配置到用户选择的文件 */
  backupConfig(): Promise<ConfigResult>;
  /** 从用户选择的文件恢复配置 */
  restoreConfig(): Promise<ConfigResult>;
  onStateChanged(callback: (states: RunState[]) => void): () => void;
  onLog(callback: (line: LogLine) => void): () => void;
  onToast(callback: (toast: Toast) => void): () => void;
}

declare global {
  interface Window {
    launcher: LauncherAPI;
  }
}
