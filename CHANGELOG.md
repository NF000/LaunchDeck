# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- 项目启动方式自动探测：给项目根目录，自动识别 exe / npm scripts / Python 入口，生成 `command` + `workDir` 建议
- 日志落盘 / 历史查看 / 导出 / 搜索 / 复制
- 托盘快捷启动、开机自启、配置备份与恢复
- 扫描文件夹 / 拖拽导入项目
- URL 协议白名单与配置结构校验（防恶意配置）
- 单元测试（Node 内置 `node:test`，零第三方依赖）

### Changed
- 配置模型重构：`path` 恒为项目根目录，命令的工作目录通过 `workDir` 单独指定
- 环境探测、启动方式探测全面异步化，扫描期间主进程不再冻结
- 退出语义：点关闭按钮隐藏到托盘；托盘右键退出或界面退出按钮才保存配置并关闭

### Fixed
- 隐藏子进程黑窗（`windowsHide` + 非 detached）
- 逐行 UTF-8 / GB18030 自适应解码，解决日志乱码
- 孤儿进程按进程树对账接管，避免误杀同名进程
- 重启失败不再假报成功；恢复配置时停掉已失效项目的运行中进程
- 启动加载坏配置时隔离备份，避免界面白屏

## [0.1.0] - 2026-12-20

- 初始版本：Electron + TypeScript 本地项目启动器，卡片式管理、一键启动/停止/重启。
