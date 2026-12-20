# LaunchDeck（启动台）

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

本地项目集中管理与一键启动器。把散落在各处的开发项目收进一个卡片式界面，点一下就启动、停止、重启，不用每次进文件夹找脚本。

- **Electron + TypeScript**，无前端构建链（tsc 直出）
- **纯本地**：不联网、不上传、无遥测
- **Windows 优先**：任务栏/托盘原生图标，进程树启停，无黑窗

## 快速开始

环境要求：Node.js 18+（推荐 22+）与 npm。

```powershell
git clone https://github.com/NF000/LaunchDeck.git
cd LaunchDeck
npm install
npm start
```

`npm start` = 编译 + 启动 Electron 窗口。首次运行项目列表为空，点右上角「+ 添加项目」或拖文件夹进窗口即可导入；也可以参考 `projects.example.json` 手工编写 `projects.json`。

> 在某些受限终端里 Electron 可能被当成普通 Node 进程运行。若 `npm start` 起不来窗口，先执行 `$env:ELECTRON_RUN_AS_NODE = $null` 再启动。

## 截图

界面为卡片式项目列表，每张卡片显示名称、路径、状态徽章、探测到的环境和端口；顶栏提供备份、恢复、扫描导入、退出等操作；每个项目可展开实时日志面板。

## 功能

- **项目卡片**：名称 / 路径 / 状态徽章 / 探测到的环境 / 端口
- **增删改**：添加文件夹路径、编辑、删除（只删配置，不动磁盘文件；路径重复会拦截）
- **项目根 + 工作目录**：`path` 恒为项目根目录，不用再下钻到 `dist` 等子目录。命令动作可选填「工作目录」（相对项目根，留空=根），spawn 的 cwd = 根 + 工作目录。这样 PyInstaller 打包的 exe 配根路径即可，exe 在 `dist` 的细节交给工作目录
- **启动方式自动探测**：选择项目文件夹 / 点「重新探测」时，自动识别启动方式并填入命令 + 工作目录：
  - 找 `.exe`（递归，优先 `dist/`、排除安装器/依赖目录）→ `命令=xxx.exe`、`工作目录=exe所在目录`
  - 找 `package.json` 的 scripts → 推荐 `npm run dev` / `start` / `build`
  - 找 `main.py` / `app.py` → 推荐 `python xxx.py`（自动勾「用探测到的 Python 环境」）
  - 探测结果只是默认值，可随意手改；扫描/拖拽批量导入时也会把探测结果直接带入
- **批量扫描导入**：把文件夹直接拖进窗口（支持同时拖多个），自动扫出含 `package.json`/`pyproject.toml`/`.git` 等标志的项目，勾选批量导入并自动探测环境 + 启动命令；也可在扫描弹窗里手动添加多个根目录。拖进来的文件夹本身就是项目时同样能识别
- **启动动作**（可组合、按顺序执行）：
  - 运行命令（支持延迟 ms、独立工作目录）
  - 打开网页 URL（支持「等待端口就绪」——轮询 TCP 端口通了再开浏览器，比固定延时可靠）
  - 打开项目文件夹
- **一键启停**：`spawn` 起进程，Windows 用 `taskkill /T /F` 杀整棵进程树；另有「重启」按钮
- **无黑窗**：从启动器启动的项目不弹控制台黑窗。Windows 上刻意不用 `detached:true`——它会让 libuv 同时传 `DETACHED_PROCESS` 和 `CREATE_NO_WINDOW`，而微软规定两者同用时 `CREATE_NO_WINDOW` 被忽略、子进程会自己弹窗。去掉 detached 后隐藏控制台被整棵进程树继承，黑窗消失；自己进文件夹手动启动不受影响
- **状态**：启动中 / 运行中 / 失败 / 停止中 / 已停止
- **失败提示**：捕获 stderr + 退出码，界面红字 + Toast；启动前校验路径存在，文件夹被删会明确提示
- **自动端口**：有 URL 动作的项目首次保存时自动分配一个冷门固定端口（40000–60000 随机、避开占用和已有端口），同步更新 URL 与等待端口，之后固定不变；启动时把该端口注入 `PORT` 环境变量，服务真的监听它（覆盖项目 `.env` 里的 PORT，手动配了 PORT 则以手动为准）。托盘/无网页项目不分配
- **自定义环境变量**：每个项目可配 `KEY=VALUE`（一行一个），注入到所有命令
- **实时日志**：每个项目的 stdout/stderr/system 输出，可展开查看；逐行自适应解码（UTF-8 优先、GB18030 兜底），中文 Windows 下 PyInstaller 等输出 GBK 的程序不会乱码
- **日志落盘 / 历史 / 导出**：所有日志按「项目 / 日期」自动写入 `logs\<项目>\YYYY-MM-DD.log`（内存只留最近 500 行，落盘永久保留）。日志面板提供：
  - **搜索**：关键词过滤 + 高亮匹配 + `当前/总数` 计数，回车/↑↓ 跳转匹配行
  - **历史**：列出已落盘日期，点日期回看当天完整日志
  - **复制**：一键把当前视图的日志（实时或某天历史）以纯文本复制到剪贴板
  - **导出**：把该项目全部日志导出到指定 txt 文件；**目录** 按钮直接打开日志文件夹
- **配置备份 / 恢复**：顶栏「备份」把当前 `projects.json` 另存为带时间戳的文件；「恢复」从文件还原项目列表，恢复前自动把旧配置留一份到 `backups\`，防止误恢复。恢复时逐字段校验（id/name/path、actions 结构、端口范围、envVars），任一项非法即拒绝并提示原因，不写入配置；URL 动作和「打开链接」仅允许 http/https，挡住 `file:`/`cmd:` 等协议。恢复会停掉「新配置里已不存在」的运行中项目（保留仍在的项目），避免旧进程失控；启动时 `projects.json` 同样过校验，坏文件留存为 `projects.corrupt-*.json` 后以空列表启动，不再白屏
- **托盘**：真实图标，点关闭按钮隐藏到托盘；托盘菜单「快捷启动」列出收藏项目（没收藏则列全部），点一下直接启动；菜单含「开机自启」开关（Windows 写登录项）；退出时自动杀掉所有子进程，无残留
- **开机自启**：托盘菜单开关，Electron `setLoginItemSettings` 实现，设置后开机自动运行启动器
- **窗口记忆**：位置和大小自动保存，下次打开恢复
- **进程对账**：启动器重启后扫描系统进程，把上次遗留的项目进程接管回来（界面显示真实运行中，点停止能杀掉）；按 ppid 建树只接管每棵进程树的根，配合 `taskkill /T /F` 覆盖整棵子树，不漏服务进程也不接管错对象；单实例程序秒退时按进程名接管已有实例，不误报失败
- **停止可靠**：停止会等待所有 `taskkill` 回执再更新状态，全部成功才标记「已停止」，失败则保留真实状态并提示，不再出现"界面显示已停止、进程仍在跑"
- **重启可靠**：重启改为轮询等待旧进程真正退出（最多 5 秒）再启动，不再固定等 600ms；停不掉时如实报错并中止，不弹假「已重启」
- **环境探测异步**：Python 版本探测与启动方式探测全部异步化，扫描期间主进程事件循环不冻结
- **双写保护**：配置按 id 字段级合并，界面编辑保存不会覆盖主进程刚写入的 `lastUsed` / 环境探测结果

## Python 环境自动探测

每次启动前自动探测，不用手动 `conda activate`：

1. 项目内 `.venv` / `venv` / `env` 的 `Scripts\python.exe` —— 优先
2. 项目里 `environment.yml` 的 `name:` → conda 安装目录下的 `envs\<名字>\python.exe`
3. 都没有 → 保留你在编辑抽屉里**手动配置的环境**，没配才用命令里的裸 `python`

勾选「用探测到的 Python 环境执行」后，`python app.py` 会被替换为探测到的解释器绝对路径执行。不用 `conda activate`：Electron 的 shell 加载不到 conda 静态函数，直接用解释器绝对路径最稳。

## 配置

配置文件 `projects.json` 与程序放在一起：源码运行模式在项目根目录，打包模式在 exe 所在目录。同目录下还有：

- `logs\<项目>\YYYY-MM-DD.log` —— 按项目和日期落盘的日志
- `backups\auto-时间戳.json` —— 恢复配置前的自动备份

`projects.json` 含本机路径，已加入 `.gitignore` 不会入库。仓库提供 `projects.example.json` 作为模板，覆盖 Web 项目、Python 项目、绿色版 exe 三种典型配置。

每个项目的主要字段：

| 字段 | 说明 |
|---|---|
| `id` | 唯一标识 |
| `name` | 卡片显示名 |
| `path` | 项目根目录（绝对路径） |
| `actions` | 动作列表，按顺序执行。command（命令）/ url（打开网页）/ folder（打开文件夹） |
| `workDir` | 命令动作可选，相对项目根的工作目录 |
| `env` | Python 环境探测结果，一般自动填充 |
| `envVars` | 自定义环境变量数组 |
| `port` | 自动分配的固定端口 |
| `favorite` | 是否收藏（托盘快捷启动优先列出） |

## 打包（可选）

打包配置在 `package.json` 的 `build` 段，`win.target=dir` 生成绿色文件夹版（解压即用、删文件夹即卸载）。产物名 **LaunchDeck.exe**，配置/日志存 exe 同目录。

```powershell
npm install
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run package
```

产物在 `release\win-unpacked\`。把你的 `projects.json` 复制过去即可沿用原有配置。

> 源码运行版与打包版配置各自独立、互不同步；改动一边需手动复制 `projects.json` 到另一边。

## 测试

```powershell
npm test
```

= 编译 + 用 Node 内置 `node:test` 跑 `tests/` 下的单测（零第三方依赖，30 项）。覆盖 URL 白名单/配置校验、日志 UTF-8/GBK 解码、解释器替换、端口分配、启动方式异步探测等纯函数。

## 文件结构

```
LaunchDeck/
├── package.json             # 依赖与打包配置
├── tsconfig.json            # 主进程 + preload（commonjs）
├── tsconfig.renderer.json   # renderer（module:none，浏览器普通脚本）
├── projects.example.json    # 配置模板
├── src/
│   ├── main/
│   │   ├── index.ts         # 主进程入口：窗口/托盘/退出清理
│   │   ├── config.ts        # projects.json + window-state.json 读写
│   │   ├── environment.ts   # Python 环境探测（venv/conda）
│   │   ├── launch-detect.ts # 启动方式探测（exe/npm/python，异步）
│   │   ├── scanner.ts       # 文件夹批量扫描
│   │   ├── processes.ts     # 进程 spawn/kill/日志
│   │   ├── logstore.ts      # 日志落盘/列举/读取/导出
│   │   ├── security.ts      # 配置结构校验 + 外链白名单/规范化
│   │   ├── ipc.ts           # IPC 处理器（启动/停止/扫描/端口/对账）
│   │   ├── ipc-extras.ts    # IPC 辅助：日志历史/导出、开机自启、配置备份恢复
│   │   ├── ports.ts         # 冷门端口自动分配（40000-60000）
│   │   └── process-scan.ts  # 系统进程扫描（对账/单实例判定）
│   ├── preload.ts           # contextBridge 安全暴露 API
│   ├── renderer.ts          # 界面交互
│   └── shared/types.ts      # 共享类型
├── tests/                   # node:test 单测
├── static/                  # index.html（含严格 CSP）/ style.css / icon.png
├── build/                   # icon.ico / 图标生成与快捷方式脚本
└── dist/                    # tsc 编译输出（不入库）
```

## 贡献

欢迎提交 issue 和 PR。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 安全

发现安全问题请按 [SECURITY.md](SECURITY.md) 的方式反馈。

## 许可证

[MIT](LICENSE) © 2026 NF000
