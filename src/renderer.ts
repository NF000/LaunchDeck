// 渲染进程：界面交互逻辑。通过 window.launcher 调用主进程能力。
// 注意：本文件用「内联类型别名」而非 import type，配合 tsconfig.renderer.json
// 以 module:"none" 编译成浏览器可直接执行的普通脚本（不带 CommonJS 的 exports 包装）。
type Project = import("./shared/types").Project;
type ProjectAction = import("./shared/types").ProjectAction;
type PythonEnv = import("./shared/types").PythonEnv;
type RunState = import("./shared/types").RunState;
type LogLine = import("./shared/types").LogLine;
type Toast = import("./shared/types").Toast;
type ActionKind = import("./shared/types").ActionKind;
type ScanCandidate = import("./shared/types").ScanCandidate;
type LaunchDetection = import("./shared/types").LaunchDetection;
type LaunchSuggestion = import("./shared/types").LaunchSuggestion;

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`元素不存在: ${id}`);
  return el as T;
};

let projects: Project[] = [];
let states: Map<string, RunState> = new Map();
let editingId: string | null = null;
let draftActions: ProjectAction[] = [];
let detectedEnv: PythonEnv | null = null;

// ---------- 工具 ----------
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function showToast(text: string, type: Toast["type"] = "info") {
  const box = $("toastBox");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

/** 替换 URL 里的端口部分，保留协议/主机/路径 */
function replaceUrlPort(url: string, port: number): string {
  try {
    const u = new URL(url);
    u.port = String(port);
    return u.toString().replace(/\/$/, "") || url;
  } catch {
    return url;
  }
}

/**
 * 给「有 URL 动作但还没端口」的项目自动分配一次冷门固定端口。
 * 分配结果写回项目对象（port + URL 动作的 url/waitForPort），随后一并存盘，
 * 之后端口固定不再变。已有端口的项目不重复分配。
 */
async function ensurePorts(): Promise<void> {
  const needs = projects.filter(
    (p) => !p.port && p.actions.some((a) => a.kind === "url" && a.url),
  );
  if (needs.length === 0) return;
  const used = projects.map((p) => p.port).filter((p): p is number => !!p);
  try {
    const ports = await window.launcher.allocatePorts(needs.length, used);
    needs.forEach((p, i) => {
      if (ports[i] === undefined) return;
      p.port = ports[i];
      for (const a of p.actions) {
        if (a.kind === "url" && a.url) {
          a.url = replaceUrlPort(a.url, ports[i]);
          a.waitForPort = ports[i];
        }
      }
    });
  } catch (e) {
    showToast(`端口自动分配失败：${e}`, "error");
  }
}

/** 保存前先补齐自动端口，再落盘 */
async function saveProjectsSafe(): Promise<void> {
  await ensurePorts();
  await window.launcher.saveProjects(projects);
}

// ---------- 项目列表 ----------
function statusOf(id: string): RunState {
  return states.get(id) || { projectId: id, status: "stopped" };
}

const STATUS_LABEL: Record<string, string> = {
  stopped: "已停止",
  starting: "启动中",
  running: "运行中",
  failed: "失败",
  stopping: "停止中",
};

function actionSummary(actions: ProjectAction[]): string {
  if (!actions.length) return "未配置启动动作";
  return actions
    .map((a) => {
      const label = a.kind === "command" ? `▶ ${a.label || a.command}` :
        a.kind === "url" ? `🌐 ${a.label || a.url}` : `📁 ${a.label || "打开文件夹"}`;
      return escapeHtml(label);
    })
    .join("<br>");
}

function renderProjects() {
  const keyword = $("search").getAttribute("data-value")?.toLowerCase() || "";
  const onlyRunning = ($("onlyRunning") as HTMLInputElement).checked;
  const grid = $("projectGrid");
  const empty = $("emptyState");

  let list = projects.slice();
  // 收藏优先，其次按最近使用
  list.sort((a, b) => {
    if (!!a.favorite !== !!b.favorite) return a.favorite ? -1 : 1;
    return (b.lastUsed || "").localeCompare(a.lastUsed || "");
  });
  if (keyword) {
    list = list.filter((p) =>
      [p.name, p.path, p.env?.label || ""].some((v) => v.toLowerCase().includes(keyword)),
    );
  }
  if (onlyRunning) {
    list = list.filter((p) => statusOf(p.id).status === "running");
  }

  if (list.length === 0) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
    // 空状态分三种：真没项目 / 仅看运行中但没有在跑 / 搜索无结果。
    // 避免"有 8 个项目却提示还没有项目"的误导。
    if (projects.length === 0) {
      $("emptyIcon").textContent = "📁";
      $("emptyTitle").textContent = "还没有项目";
      $("emptyDesc").textContent = "点右上角「+ 添加项目」，把你的项目文件夹纳进来。";
    } else if (onlyRunning) {
      $("emptyIcon").textContent = "💤";
      $("emptyTitle").textContent = "当前没有运行中的项目";
      $("emptyDesc").textContent = "点项目卡片上的「启动」跑起来，或取消勾选「仅看运行中」查看全部。";
    } else {
      $("emptyIcon").textContent = "🔍";
      $("emptyTitle").textContent = "没有匹配的项目";
      $("emptyDesc").textContent = "换个关键词试试，或清空搜索框。";
    }
  } else {
    empty.classList.add("hidden");
    grid.innerHTML = list.map((p) => {
      const st = statusOf(p.id);
      const badge = st.status;
      const hasRun = ["starting", "running", "stopping"].includes(st.status);
      const envTag = p.env && p.env.type !== "none"
        ? `<span class="env-tag">${escapeHtml(p.env.label)}</span>` : "";
      const portTag = p.port ? `<span class="port-tag">:${p.port}</span>` : "";
      const failMsg = st.status === "failed" && st.message
        ? `<div class="action-summary danger-text">${escapeHtml(st.message)}</div>` : "";
      return `
        <div class="card" data-id="${p.id}">
          <div class="card-head">
            <div>
              <div class="card-title">${p.favorite ? "⭐ " : ""}${escapeHtml(p.name)}</div>
              <div class="card-path">${escapeHtml(p.path)}</div>
            </div>
            <span class="badge ${badge}">${STATUS_LABEL[st.status] || st.status}</span>
          </div>
          <div class="card-meta">
            ${envTag}${portTag}
          </div>
          <div class="action-summary">${actionSummary(p.actions)}</div>
          ${failMsg}
          <div class="card-actions">
            ${hasRun
              ? `<button class="btn btn-stop" data-act="stop">■ 停止</button>
                 <button class="btn btn-ghost" data-act="restart">↻ 重启</button>`
              : `<button class="btn btn-run" data-act="start">▶ 启动</button>`}
            <button class="btn btn-ghost" data-act="log">日志</button>
            <button class="btn btn-ghost" data-act="folder">文件夹</button>
            <div class="spacer"></div>
            <button class="btn btn-ghost" data-act="edit">编辑</button>
          </div>
        </div>`;
    }).join("");
  }

  const running = [...states.values()].filter((s) => s.status === "running").length;
  $("statLine").textContent = `${projects.length} 个项目 · ${running} 个运行中`;
}

// ---------- 卡片事件（事件委托） ----------
$("projectGrid").addEventListener("click", async (e) => {
  const target = e.target as HTMLElement;
  const btn = target.closest("button[data-act]") as HTMLButtonElement | null;
  if (!btn) return;
  const card = btn.closest(".card") as HTMLElement;
  const id = card.dataset.id!;
  const project = projects.find((p) => p.id === id);
  if (!project) return;

  switch (btn.dataset.act) {
    case "start":
      await window.launcher.startProject(id);
      break;
    case "stop":
      await window.launcher.stopProject(id);
      break;
    case "restart":
      await window.launcher.restartProject(id);
      break;
    case "folder":
      await window.launcher.openFolder(project.path);
      break;
    case "edit":
      openDrawer(project);
      break;
    case "log":
      openLog(project);
      break;
  }
});

// 搜索 & 过滤
$("search").addEventListener("input", (e) => {
  $("search").setAttribute("data-value", (e.target as HTMLInputElement).value);
  renderProjects();
});
$("onlyRunning").addEventListener("change", renderProjects);

// ---------- 抽屉：添加 / 编辑 ----------
function actionItemHtml(action: ProjectAction, index: number): string {
  const kindLabel: Record<ActionKind, string> = {
    command: "运行命令", url: "打开网页", folder: "打开文件夹",
  };
  let fields = "";
  if (action.kind === "command") {
    const wd = action.workDir || ".";
    fields = `
      <input type="text" class="a-label" value="${escapeHtml(action.label || "")}" placeholder="动作名称，如：启动后端">
      <input type="text" class="a-command" value="${escapeHtml(action.command || "")}" placeholder="命令，如：python app.py 或 npm run dev">
      <div class="action-opts">
        <label>工作目录 <input type="text" class="a-workdir" value="${escapeHtml(wd)}" placeholder="相对项目根，.（根）/ dist 等"></label>
        <label><input type="checkbox" class="a-useenv" ${action.useDetectedEnv ? "checked" : ""}> 用探测到的 Python 环境执行</label>
        <label>延迟 <input type="number" class="a-delay" value="${action.delayMs || 0}" min="0"> ms</label>
      </div>`;
  } else if (action.kind === "url") {
    fields = `
      <input type="text" class="a-label" value="${escapeHtml(action.label || "")}" placeholder="动作名称，如：打开前端">
      <input type="text" class="a-url" value="${escapeHtml(action.url || "")}" placeholder="http://localhost:3000">
      <div class="action-opts">
        <label>等待端口 <input type="number" class="a-waitport" value="${action.waitForPort || 0}" min="0" max="65535" placeholder="自动"></label>
        <label>另延迟 <input type="number" class="a-delay" value="${action.delayMs || 0}" min="0"> ms</label>
      </div>`;
  } else {
    fields = `
      <input type="text" class="a-label" value="${escapeHtml(action.label || "")}" placeholder="动作名称，如：打开项目目录">
      <div class="action-opts">
        <label>延迟 <input type="number" class="a-delay" value="${action.delayMs || 0}" min="0"> ms</label>
      </div>`;
  }
  return `
    <div class="action-item" data-index="${index}" data-kind="${action.kind}">
      <div class="action-item-head">
        <span class="action-kind">${kindLabel[action.kind]}</span>
        <button class="btn btn-ghost btn-sm" data-remove="${index}">移除</button>
      </div>
      ${fields}
    </div>`;
}

function renderDraftActions() {
  $("actionList").innerHTML = draftActions.map(actionItemHtml).join("");
}

function openDrawer(project?: Project) {
  editingId = project?.id || null;
  $("drawerTitle").textContent = project ? "编辑项目" : "添加项目";
  $("fName").setAttribute("value", project?.name || "");
  ($("fName") as HTMLInputElement).value = project?.name || "";
  ($("fPath") as HTMLInputElement).value = project?.path || "";
  ($("fPort") as HTMLInputElement).value = project?.port?.toString() || "";
  ($("fFavorite") as HTMLInputElement).checked = !!project?.favorite;
  ($("fEnvVars") as HTMLTextAreaElement).value = (project?.envVars || [])
    .map((v) => `${v.key}=${v.value}`).join("\n");
  draftActions = project ? JSON.parse(JSON.stringify(project.actions)) : [];
  detectedEnv = project?.env || null;
  updateEnvBadge();
  renderDraftActions();
  ($("btnDelete") as HTMLButtonElement).hidden = !project;

  $("drawer").classList.remove("hidden");
  $("drawerMask").classList.remove("hidden");
}

function closeDrawer() {
  $("drawer").classList.add("hidden");
  $("drawerMask").classList.add("hidden");
  editingId = null;
}

function updateEnvBadge() {
  const badge = $("envBadge");
  if (detectedEnv && detectedEnv.type !== "none") {
    badge.textContent = `${detectedEnv.label} · ${detectedEnv.pythonPath}`;
    badge.classList.add("detected");
  } else {
    badge.textContent = "未探测到 Python 环境（命令需自行写全路径）";
    badge.classList.remove("detected");
  }
}

/** 把一条探测建议填入 draftActions：有 command 动作就更新第一个，否则新建 */
function applyLaunchSuggestion(s: LaunchSuggestion) {
  const idx = draftActions.findIndex((a) => a.kind === "command");
  if (idx >= 0) {
    const a = draftActions[idx];
    a.command = s.command;
    a.workDir = s.workDir === "." ? "" : s.workDir;
    a.label = a.label || s.label;
    a.useDetectedEnv = s.useDetectedEnv;
  } else {
    draftActions.unshift({
      id: uid(),
      kind: "command",
      label: s.label,
      command: s.command,
      workDir: s.workDir === "." ? "" : s.workDir,
      useDetectedEnv: s.useDetectedEnv,
      delayMs: 0,
    });
  }
  renderDraftActions();
}

/**
 * 探测项目根目录的启动方式并自动填入。
 * @param replace 为 true 时覆盖已有 command（重新探测）；false 时仅在没有 command 动作时填。
 */
async function autoDetectLaunch(replace: boolean): Promise<void> {
  const p = ($("fPath") as HTMLInputElement).value.trim();
  if (!p) { showToast("请先填项目路径", "error"); return; }
  try {
    const detection: LaunchDetection = await window.launcher.detectLaunch(p);
    if (!detection.primary) {
      showToast("未自动识别启动方式，请手动填写命令", "info");
      return;
    }
    const hasCommand = draftActions.some((a) => a.kind === "command");
    if (replace || !hasCommand) {
      applyLaunchSuggestion(detection.primary);
      const alt = detection.alternatives.length ? `（另有 ${detection.alternatives.length} 个候选）` : "";
      showToast(`已自动填入：${detection.primary.command}${alt}`, "success");
    }
  } catch (e) {
    showToast(`启动方式探测失败：${e}`, "error");
  }
}

$("btnAdd").addEventListener("click", () => openDrawer());
$("btnCloseDrawer").addEventListener("click", closeDrawer);
$("btnCancel").addEventListener("click", closeDrawer);
$("drawerMask").addEventListener("click", closeDrawer);

$("btnPickFolder").addEventListener("click", async () => {
  const folder = await window.launcher.selectFolder();
  if (folder) {
    ($("fPath") as HTMLInputElement).value = folder;
    if (!($("fName") as HTMLInputElement).value.trim()) {
      ($("fName") as HTMLInputElement).value = folder.split(/[\\/]/).pop() || "";
    }
    detectedEnv = await window.launcher.detectEnv(folder);
    updateEnvBadge();
    // 自动探测启动方式（exe / npm / python），填入 command + workDir
    await autoDetectLaunch(false);
  }
});

$("btnRedetect").addEventListener("click", async () => {
  const p = ($("fPath") as HTMLInputElement).value.trim();
  if (!p) { showToast("请先填项目路径", "error"); return; }
  detectedEnv = await window.launcher.detectEnv(p);
  updateEnvBadge();
  await autoDetectLaunch(true);
  showToast("已重新探测环境与启动方式", "success");
});

// 添加动作
document.querySelectorAll(".action-add button[data-kind]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const kind = (btn as HTMLElement).dataset.kind as ActionKind;
    draftActions.push({ id: uid(), kind, label: "", command: "", url: "", delayMs: 0, useDetectedEnv: true });
    renderDraftActions();
  });
});

// 移除动作（事件委托）
$("actionList").addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const removeBtn = target.closest("button[data-remove]") as HTMLButtonElement | null;
  if (!removeBtn) return;
  const index = parseInt(removeBtn.dataset.remove!, 10);
  draftActions.splice(index, 1);
  renderDraftActions();
});

function collectDraftActions(): ProjectAction[] {
  const items = document.querySelectorAll("#actionList .action-item");
  return Array.from(items).map((item) => {
    const el = item as HTMLElement;
    const kind = el.dataset.kind as ActionKind;
    const action: ProjectAction = {
      id: uid(),
      kind,
      label: (el.querySelector(".a-label") as HTMLInputElement)?.value.trim() || "",
      delayMs: parseInt((el.querySelector(".a-delay") as HTMLInputElement)?.value || "0", 10) || 0,
    };
    if (kind === "command") {
      action.command = (el.querySelector(".a-command") as HTMLInputElement)?.value.trim() || "";
      const wd = (el.querySelector(".a-workdir") as HTMLInputElement)?.value.trim() || ".";
      action.workDir = wd === "." ? "" : wd;
      action.useDetectedEnv = (el.querySelector(".a-useenv") as HTMLInputElement)?.checked || false;
    } else if (kind === "url") {
      action.url = (el.querySelector(".a-url") as HTMLInputElement)?.value.trim() || "";
      action.waitForPort = parseInt((el.querySelector(".a-waitport") as HTMLInputElement)?.value || "0", 10) || 0;
    }
    return action;
  });
}

function parseEnvVars(text: string) {
  return text.split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line) => {
      const idx = line.indexOf("=");
      return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
    })
    .filter((v) => v.key);
}

$("btnSave").addEventListener("click", async () => {
  const name = ($("fName") as HTMLInputElement).value.trim();
  const path = ($("fPath") as HTMLInputElement).value.trim();
  if (!name || !path) { showToast("项目名称和路径必填", "error"); return; }

  // 去重校验：路径重复（编辑时排除自己）
  const normalized = path.replace(/[\\/]+$/, "").toLowerCase();
  const duplicate = projects.find((p) =>
    p.id !== editingId && p.path.replace(/[\\/]+$/, "").toLowerCase() === normalized);
  if (duplicate) {
    showToast(`路径已存在：${duplicate.name}`, "error");
    return;
  }

  const portRaw = ($("fPort") as HTMLInputElement).value.trim();
  const project: Project = {
    id: editingId || uid(),
    name,
    path,
    actions: collectDraftActions(),
    env: detectedEnv || undefined,
    port: portRaw ? parseInt(portRaw, 10) : undefined,
    favorite: ($("fFavorite") as HTMLInputElement).checked,
    lastUsed: projects.find((p) => p.id === editingId)?.lastUsed,
    envVars: parseEnvVars(($("fEnvVars") as HTMLTextAreaElement).value),
  };

  if (editingId) {
    const idx = projects.findIndex((p) => p.id === editingId);
    if (idx >= 0) projects[idx] = project;
  } else {
    projects.push(project);
  }
  await saveProjectsSafe();
  renderProjects();
  closeDrawer();
  showToast("已保存", "success");
});

$("btnDelete").addEventListener("click", async () => {
  if (!editingId) return;
  if (!confirm("确定删除这个项目？（不会删除磁盘上的文件）")) return;
  // 先停掉该项目的进程，避免残留
  await window.launcher.stopProject(editingId);
  projects = projects.filter((p) => p.id !== editingId);
  await saveProjectsSafe();
  renderProjects();
  closeDrawer();
  showToast("项目已移除", "info");
});

// ---------- 日志面板 ----------
let logProjectId: string | null = null;
/** 内存日志：每个项目保留最近 500 行结构化日志（历史落盘由主进程负责） */
const logBuffer = new Map<string, LogLine[]>();
/** 当前视图显示的行（实时 or 某天历史） */
let logViewLines: LogLine[] = [];
let logHistoryDate: string | null = null; // null = 实时视图
let logSearchKeyword = "";
let logMatches: HTMLElement[] = [];
let logMatchIndex = -1;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const formatLogLine = (line: LogLine): string => {
  const prefix = line.time ? `[${new Date(line.time).toLocaleTimeString("zh-CN")}] ` : "";
  return `${prefix}${line.text}`;
};

/** 把当前视图的日志渲染成 HTML：按流着色 + 关键词高亮 */
function renderLogView() {
  const content = $("logContent");
  if (logViewLines.length === 0) {
    content.innerHTML = "(暂无日志)";
    logMatches = [];
    logMatchIndex = -1;
    updateMatchCount();
    return;
  }
  const kw = logSearchKeyword.trim();
  const escKw = escapeHtml(kw);
  const re = kw ? new RegExp(escapeRegExp(escKw), "gi") : null;
  let html = "";
  for (const line of logViewLines) {
    const cls = line.stream === "stderr" ? "log-line-stderr"
      : line.stream === "system" ? "log-line-system" : "";
    let text = escapeHtml(formatLogLine(line));
    if (re) text = text.replace(re, (m) => `<mark>${m}</mark>`);
    html += `<span class="${cls}">${text}</span>\n`;
  }
  content.innerHTML = html;
  logMatches = Array.from(content.querySelectorAll("mark"));
  logMatchIndex = logMatches.length ? 0 : -1;
  highlightCurrentMatch();
  updateMatchCount();
}

function updateMatchCount() {
  $("logMatchCount").textContent = logMatches.length
    ? `${logMatchIndex + 1}/${logMatches.length}`
    : (logSearchKeyword.trim() ? "0/0" : "");
}

function highlightCurrentMatch() {
  logMatches.forEach((m, i) => m.classList.toggle("hit-current", i === logMatchIndex));
  if (logMatchIndex >= 0 && logMatches[logMatchIndex]) {
    logMatches[logMatchIndex].scrollIntoView({ block: "center" });
  }
}

function gotoMatch(delta: number) {
  if (logMatches.length === 0) return;
  logMatchIndex = (logMatchIndex + delta + logMatches.length) % logMatches.length;
  highlightCurrentMatch();
  updateMatchCount();
}

function openLog(project: Project) {
  logProjectId = project.id;
  logHistoryDate = null;
  $("logProjectName").textContent = project.name;
  $("logHistoryBar").classList.add("hidden");
  ($("logSearch") as HTMLInputElement).value = "";
  logSearchKeyword = "";
  logViewLines = (logBuffer.get(project.id) || []).slice();
  renderLogView();
  $("logPanel").classList.remove("hidden");
  requestAnimationFrame(() => {
    const content = $("logContent");
    content.scrollTop = content.scrollHeight;
  });
}

$("btnCloseLog").addEventListener("click", () => {
  $("logPanel").classList.add("hidden");
  logProjectId = null;
});

$("btnClearLog").addEventListener("click", () => {
  if (logProjectId) logBuffer.set(logProjectId, []);
  if (!logHistoryDate) {
    logViewLines = [];
    renderLogView();
  }
});

/**
 * 日志渲染节流：刷屏项目每秒能推几十行，逐行全量重建 DOM 会卡住界面。
 * 数据照常进 buffer，渲染合并到 100ms 一次。搜索/清屏/切历史等主动操作
 * 仍走同步 renderLogView，不受节流影响。
 */
let logRenderTimer: number | null = null;
function scheduleLogRender() {
  if (logRenderTimer !== null) return;
  logRenderTimer = window.setTimeout(() => {
    logRenderTimer = null;
    renderLogView();
    requestAnimationFrame(() => { const c = $("logContent"); c.scrollTop = c.scrollHeight; });
  }, 100);
}

function appendLog(line: LogLine) {
  const lines = logBuffer.get(line.projectId) || [];
  lines.push(line);
  if (lines.length > 500) lines.shift(); // 防止无限增长
  logBuffer.set(line.projectId, lines);
  if (logProjectId === line.projectId && !logHistoryDate) {
    logViewLines = lines.slice();
    scheduleLogRender();
  }
}

// 日志搜索 / 跳转
$("logSearch").addEventListener("input", (e) => {
  logSearchKeyword = (e.target as HTMLInputElement).value;
  renderLogView();
});
$("logSearch").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); gotoMatch(e.shiftKey ? -1 : 1); }
});
$("btnLogPrev").addEventListener("click", () => gotoMatch(-1));
$("btnLogNext").addEventListener("click", () => gotoMatch(1));

// 把落盘文本解析回结构化日志（兼容旧格式无 [stream] 段的纯文本行）
function parseLogText(text: string): LogLine[] {
  return text.split("\n").filter((l) => l.trim().length > 0).map((raw) => {
    const m = raw.match(/^\[([^\]]+)\] \[(stdout|stderr|system)\] (.*)$/);
    if (m) {
      return { projectId: logProjectId!, actionId: "history", stream: m[2] as LogLine["stream"], text: m[3], time: m[1] };
    }
    return { projectId: logProjectId!, actionId: "history", stream: "system" as LogLine["stream"], text: raw, time: "" };
  });
}

// 历史日志：列出落盘日期，点击切换查看
$("btnLogHistory").addEventListener("click", async () => {
  if (!logProjectId) return;
  const bar = $("logHistoryBar");
  try {
    const files = await window.launcher.listLogs(logProjectId);
    if (files.length === 0) {
      bar.innerHTML = '<span class="hint">暂无已落盘的历史日志</span>';
    } else {
      const chips = files.map((f) =>
        `<button class="log-history-chip${f.date === logHistoryDate ? " active" : ""}" data-date="${f.date}">${f.date} · ${Math.ceil(f.bytes / 1024)}KB</button>`
      ).join("");
      bar.innerHTML = `<span class="hint">历史：</span>${chips}<button class="log-history-chip" data-date="live">← 返回实时</button>`;
    }
    bar.classList.remove("hidden");
  } catch (e) {
    showToast(`读取历史列表失败：${e}`, "error");
  }
});

$("logHistoryBar").addEventListener("click", async (e) => {
  const btn = (e.target as HTMLElement).closest("button[data-date]") as HTMLButtonElement | null;
  if (!btn || !logProjectId) return;
  const date = btn.dataset.date!;
  if (date === "live") {
    logHistoryDate = null;
    logViewLines = (logBuffer.get(logProjectId) || []).slice();
  } else {
    logHistoryDate = date;
    const text = await window.launcher.readLog(logProjectId, date);
    logViewLines = parseLogText(text);
  }
  $("logHistoryBar").querySelectorAll(".log-history-chip").forEach((c) => c.classList.remove("active"));
  if (date !== "live") btn.classList.add("active");
  renderLogView();
});

/** 一键复制：优先用 Clipboard API，失败回退到 execCommand（兼容 file:// 场景） */
async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 回退 */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.className = "clipboard-helper";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

$("btnCopyLog").addEventListener("click", async () => {
  if (!logProjectId || logViewLines.length === 0) {
    showToast("暂无日志可复制", "error");
    return;
  }
  const text = logViewLines.map(formatLogLine).join("\n");
  const ok = await copyTextToClipboard(text);
  if (ok) showToast(`已复制 ${logViewLines.length} 行日志`, "success");
  else showToast("复制失败，请手动选中日志复制", "error");
});

$("btnExportLog").addEventListener("click", async () => {
  if (!logProjectId) return;
  const result = await window.launcher.exportLogs(logProjectId);
  if (result.ok) showToast(`日志已导出：${result.path}`, "success");
  else if (result.error) showToast(`导出失败：${result.error}`, "error");
});

$("btnOpenLogDir").addEventListener("click", async () => {
  if (!logProjectId) return;
  await window.launcher.openLogsDir(logProjectId);
});

// ---------- 扫描文件夹弹窗 ----------
let scanCandidates: ScanCandidate[] = [];
const selectedScanPaths = new Set<string>();
/** 扫描来源：可多个，拖拽导入时由拖入的文件夹填充 */
let scanRoots: string[] = [];

/** 路径去重（忽略末尾斜杠与大小写） */
function uniquePaths(list: string[]): string[] {
  const seen = new Set<string>();
  return list.filter((p) => {
    const key = p.replace(/[\\/]+$/, "").toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function renderScanRoots() {
  $("scanRootList").innerHTML = scanRoots.map((p, i) => `
    <div class="scan-root-chip">
      <span class="chip-icon">📁</span>
      <span class="chip-path" title="${escapeHtml(p)}">${escapeHtml(p)}</span>
      <button class="btn btn-ghost btn-sm" data-remove-root="${i}">移除</button>
    </div>`).join("");
}

$("scanRootList").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest("button[data-remove-root]") as HTMLButtonElement | null;
  if (!btn) return;
  scanRoots.splice(parseInt(btn.dataset.removeRoot!, 10), 1);
  renderScanRoots();
});

function openScanModal() {
  scanRoots = [];
  scanCandidates = [];
  selectedScanPaths.clear();
  ($("scanRoot") as HTMLInputElement).value = "";
  renderScanRoots();
  $("scanResult").innerHTML = '<div class="scan-empty">添加扫描来源后点「开始扫描」，或直接把文件夹拖进窗口</div>';
  $("scanCount").textContent = "";
  ($("btnImportSelected") as HTMLButtonElement).disabled = true;
  $("scanModal").classList.remove("hidden");
}

function closeScanModal() {
  $("scanModal").classList.add("hidden");
}

$("btnScan").addEventListener("click", openScanModal);
$("btnCloseScan").addEventListener("click", closeScanModal);
$("btnCancelScan").addEventListener("click", closeScanModal);
$("scanModal").addEventListener("click", (e) => {
  if (e.target === $("scanModal")) closeScanModal();
});

$("btnPickScanRoot").addEventListener("click", async () => {
  const folder = await window.launcher.selectFolder();
  if (!folder) return;
  scanRoots = uniquePaths([...scanRoots, folder]);
  renderScanRoots();
  ($("scanRoot") as HTMLInputElement).value = "";
});

$("btnAddScanRoot").addEventListener("click", () => {
  const input = $("scanRoot") as HTMLInputElement;
  const p = input.value.trim();
  if (!p) { showToast("请输入文件夹路径", "error"); return; }
  scanRoots = uniquePaths([...scanRoots, p]);
  renderScanRoots();
  input.value = "";
});

/** 执行扫描（手动点击 / 拖拽导入共用） */
async function runScan() {
  if (scanRoots.length === 0) {
    showToast("请先添加扫描来源", "error");
    return;
  }
  const btn = $("btnDoScan") as HTMLButtonElement;
  btn.textContent = "扫描中…";
  btn.disabled = true;
  try {
    scanCandidates = await window.launcher.scanPaths(scanRoots);
    selectedScanPaths.clear();
    renderScanResults();
    showToast(`扫描完成，找到 ${scanCandidates.length} 个项目`, "success");
  } catch (e) {
    showToast(`扫描失败：${e}`, "error");
  } finally {
    btn.textContent = "开始扫描";
    btn.disabled = false;
  }
}

$("btnDoScan").addEventListener("click", runScan);

function renderScanResults() {
  const box = $("scanResult");
  if (scanCandidates.length === 0) {
    box.innerHTML = '<div class="scan-empty">没找到项目文件夹（需要含 package.json / pyproject.toml / .git 等标志文件）</div>';
    $("scanCount").textContent = "";
    ($("btnImportSelected") as HTMLButtonElement).disabled = true;
    return;
  }
  box.innerHTML = scanCandidates.map((c, i) => {
    const envTag = c.env.type !== "none"
      ? `<span class="scan-env">${escapeHtml(c.env.label)}</span>` : "";
    const markers = c.markers.map((m) => `<span class="scan-marker">${escapeHtml(m)}</span>`).join("");
    const checked = selectedScanPaths.has(c.path);
    return `
      <label class="scan-item ${c.alreadyAdded ? "added" : ""}" data-index="${i}">
        <input type="checkbox" ${checked ? "checked" : ""} ${c.alreadyAdded ? "disabled" : ""}>
        <div class="scan-item-info">
          <div class="scan-item-name">${c.alreadyAdded ? "✓ " : ""}${escapeHtml(c.name)}</div>
          <div class="scan-item-path">${escapeHtml(c.path)}</div>
          <div class="scan-item-meta">${markers}${envTag}</div>
        </div>
      </label>`;
  }).join("");

  box.querySelectorAll<HTMLInputElement>(".scan-item input[type=checkbox]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const item = cb.closest(".scan-item") as HTMLElement;
      const c = scanCandidates[parseInt(item.dataset.index!, 10)];
      if (cb.checked) selectedScanPaths.add(c.path);
      else selectedScanPaths.delete(c.path);
      updateScanCount();
    });
  });
  updateScanCount();
}

function updateScanCount() {
  const count = selectedScanPaths.size;
  $("scanCount").textContent = `已选 ${count} 项`;
  ($("btnImportSelected") as HTMLButtonElement).disabled = count === 0;
}

$("btnImportSelected").addEventListener("click", async () => {
  const chosen = scanCandidates.filter((c) => selectedScanPaths.has(c.path) && !c.alreadyAdded);
  if (chosen.length === 0) { showToast("没有可导入的新项目", "error"); return; }
  let withLaunch = 0;
  for (const c of chosen) {
    const launch = c.launch;
    const actions: ProjectAction[] = [];
    if (launch?.primary) {
      const s = launch.primary;
      actions.push({
        id: uid(),
        kind: "command",
        label: s.label,
        command: s.command,
        workDir: s.workDir === "." ? "" : s.workDir,
        useDetectedEnv: s.useDetectedEnv,
        delayMs: 0,
      });
      withLaunch++;
    }
    projects.push({
      id: uid(),
      name: c.name,
      path: c.path,
      actions,  // 探测到启动方式则自动带入，否则留空由用户编辑
      env: c.env,
      lastUsed: "",
    });
  }
  await saveProjectsSafe();
  renderProjects();
  closeScanModal();
  const tail = withLaunch ? `，其中 ${withLaunch} 个已自动配好启动命令` : "，点「编辑」配置启动动作";
  showToast(`已导入 ${chosen.length} 个项目${tail}`, "success");
});

// ---------- 拖拽文件夹批量导入 ----------
let dragDepth = 0;
const hasFiles = (e: DragEvent) =>
  Array.from(e.dataTransfer?.items || []).some((item) => item.kind === "file");

document.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  $("dropOverlay").classList.remove("hidden");
});

document.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); // 关键：阻止 Electron 把拖入的文件当导航打开
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
});

document.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) $("dropOverlay").classList.add("hidden");
});

document.addEventListener("drop", async (e) => {
  e.preventDefault(); // 关键：阻止导航
  dragDepth = 0;
  $("dropOverlay").classList.add("hidden");

  const files = Array.from(e.dataTransfer?.files || []);
  if (files.length === 0) return;
  const paths = files
    .map((file) => window.launcher.getPathForFile(file))
    .filter((p) => !!p);
  if (paths.length === 0) {
    showToast("无法获取拖入文件夹的路径", "error");
    return;
  }

  // 打开扫描弹窗，把拖入的文件夹设为扫描源并自动扫描
  openScanModal();
  scanRoots = uniquePaths(paths);
  renderScanRoots();
  await runScan();
});

// ---------- 配置备份 / 恢复 ----------
$("btnBackup").addEventListener("click", async () => {
  await saveProjectsSafe();
  const result = await window.launcher.backupConfig();
  if (result.ok) showToast(`配置已备份：${result.path}`, "success");
  else if (result.error) showToast(`备份失败：${result.error}`, "error");
});

$("btnRestore").addEventListener("click", async () => {
  const result = await window.launcher.restoreConfig();
  if (result.ok) {
    projects = await window.launcher.listProjects();
    renderProjects();
    showToast("配置已恢复，项目列表已刷新", "success");
  } else if (result.error) {
    showToast(`恢复失败：${result.error}`, "error");
  }
});

// ---------- 退出 ----------
$("btnQuit").addEventListener("click", async () => {
  await saveProjectsSafe();
  await window.launcher.quitApp();
});

// ---------- 初始化 ----------
async function init() {
  try {
    // 订阅主进程推送
    window.launcher.onStateChanged((next) => {
      states = new Map(next.map((s) => [s.projectId, s]));
      renderProjects();
    });
    window.launcher.onLog((line) => {
      appendLog(line);
      if (line.stream === "system" && line.text.includes("启动失败")) {
        showToast(line.text, "error");
      }
    });
    window.launcher.onToast((toast) => showToast(toast.text, toast.type));

    projects = await window.launcher.listProjects();
    renderProjects();
  } catch (error) {
    // 初始化失败时不能让顶栏永远卡在「正在读取…」，给明确提示
    console.error("[renderer] 初始化失败:", error);
    $("statLine").textContent = "加载失败，请重启程序";
    showToast(`加载失败：${error}`, "error");
  }
}

init();
