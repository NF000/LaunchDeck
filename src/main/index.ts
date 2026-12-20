// 主进程入口：创建窗口、托盘，注册 IPC。
import { app, BrowserWindow, Tray, Menu, nativeImage, screen, type MenuItemConstructorOptions } from "electron";
import path from "node:path";
import type { Project } from "../shared/types";
import { registerIpc } from "./ipc";
import { loadWindowState, saveWindowState } from "./config";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

// 进程清理回调由 registerIpc 注入（避免循环依赖）
let cleanupProcesses: () => void = () => {};
export function setCleanupHandler(fn: () => void): void {
  cleanupProcesses = fn;
}

// 退出前保存配置回调由 registerIpc 注入（避免循环依赖）。
// 只在真正退出时调用：点 X 隐藏到托盘不走 before-quit，因此不会保存、也不会杀子进程。
let saveBeforeQuit: () => void = () => {};
export function setSaveBeforeQuitHandler(fn: () => void): void {
  saveBeforeQuit = fn;
}

// 托盘快捷启动能力由 registerIpc 注入（避免循环依赖）
interface TrayController {
  getProjects: () => Project[];
  startProject: (id: string) => void;
}
let trayController: TrayController | null = null;
export function setTrayController(ctrl: TrayController): void {
  trayController = ctrl;
  refreshTrayMenu();
}

/** 重建托盘菜单（项目增删改、恢复配置后调用） */
export function refreshTrayMenu(): void {
  if (!tray) return;
  const projects = trayController?.getProjects() || [];
  const favorites = projects.filter((p) => p.favorite);
  const startList = favorites.length ? favorites : projects;

  const startSub: MenuItemConstructorOptions[] = startList.length
    ? startList.slice(0, 15).map((p) => ({
        label: `${p.favorite ? "★ " : ""}${p.name}`,
        click: () => trayController?.startProject(p.id),
      }))
    : [{ label: "（暂无项目）", enabled: false }];

  const autoLaunch = app.getLoginItemSettings().openAtLogin;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: "显示 / 隐藏",
        click: () => {
          if (mainWindow?.isVisible()) mainWindow.hide();
          else { mainWindow?.show(); mainWindow?.focus(); }
        },
      },
      { label: "快捷启动", submenu: startSub },
      { type: "separator" },
      {
        label: "开机自启",
        type: "checkbox",
        checked: autoLaunch,
        click: (item) => {
          try {
            const options: Electron.Settings = { openAtLogin: item.checked };
            if (process.platform === "win32") options.args = app.isPackaged ? [] : [app.getAppPath()];
            app.setLoginItemSettings(options);
          } catch (error) {
            console.warn("[tray] 设置开机自启失败:", error);
          }
        },
      },
      { type: "separator" },
      { label: "退出", click: () => app.quit() },
    ]),
  );
}

// 单实例锁：重复启动时聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
  });

  // 统一退出前处理：只有真正退出才触发（点 X 隐藏到托盘不走这里）。
  // 先保存配置，再杀掉所有由启动器拉起的子进程。
  app.on("before-quit", () => {
    isQuitting = true;
    saveBeforeQuit();
    cleanupProcesses();
  });

  app.whenReady().then(() => {
    // 恢复窗口位置/大小，防止超出屏幕
    const saved = loadWindowState();
    const workArea = screen.getPrimaryDisplay().workArea;
    const width = saved?.width && saved.width >= 860 ? saved.width : 1180;
    const height = saved?.height && saved.height >= 560 ? saved.height : 760;
    let x = saved?.x;
    let y = saved?.y;
    if (x === undefined || y === undefined ||
        x < workArea.x - 100 || y < workArea.y - 100 ||
        x > workArea.x + workArea.width || y > workArea.y + workArea.height) {
      x = workArea.x + Math.round((workArea.width - width) / 2);
      y = workArea.y + Math.round((workArea.height - height) / 2);
    }

    mainWindow = new BrowserWindow({
      x, y, width, height,
      minWidth: 860,
      minHeight: 560,
      title: "LaunchDeck",
      autoHideMenuBar: true,
      icon: path.join(__dirname, "../../static/icon.png"),
      webPreferences: {
        preload: path.join(__dirname, "../preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    if (saved?.maximized) mainWindow.maximize();

    mainWindow.loadFile(path.join(__dirname, "../../static/index.html"));

    // 开发期可打开 DevTools：环境变量 PL_DEVTOOLS=1
    if (process.env.PL_DEVTOOLS === "1") {
      mainWindow.webContents.openDevTools();
    }

    registerIpc(
      () => mainWindow,
      (channel, payload) => {
        mainWindow?.webContents.send(channel, payload);
      },
    );

    // 托盘：真实图标 + 点击显示/隐藏窗口
    try {
      const iconPath = path.join(__dirname, "../../static/icon.png");
      const icon = nativeImage.createFromPath(iconPath);
      tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
      tray.setToolTip("LaunchDeck");
      refreshTrayMenu();
      tray.on("click", () => {
        if (mainWindow?.isVisible()) mainWindow.hide();
        else { mainWindow?.show(); mainWindow?.focus(); }
      });
    } catch (error) {
      console.warn("[tray] 托盘创建失败（不影响主界面）:", error);
    }

    // 保存窗口状态（节流：resize/move 时延迟写）
    let saveTimer: NodeJS.Timeout | null = null;
    const scheduleSave = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const bounds = mainWindow.getBounds();
        const maximized = mainWindow.isMaximized();
        saveWindowState({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, maximized });
      }, 400);
    };
    mainWindow.on("resize", scheduleSave);
    mainWindow.on("move", scheduleSave);
    mainWindow.on("maximize", scheduleSave);
    mainWindow.on("unmaximize", scheduleSave);
    mainWindow.on("close", () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const bounds = mainWindow.getBounds();
      saveWindowState({
        x: bounds.x, y: bounds.y,
        width: bounds.width, height: bounds.height,
        maximized: mainWindow.isMaximized(),
      });
    });

    mainWindow.on("close", (event) => {
      // 关闭窗口时隐藏到托盘，真正退出走托盘菜单或 app:quit
      if (!isQuitting) {
        event.preventDefault();
        mainWindow?.hide();
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
