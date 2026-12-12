# 莓好时光 (MeiHaoTime)

原生 Windows 影视与音视频聚合桌面客户端（`.NET 8 WinForms + WebView2`），支持便携版与安装版双版本分发及应用内在线更新。

## 特性概览

- **纯净内置默认源**：仅内置 **TMDB** 发现、**播客**（`podcasts.webox.js`）与 **电台**（`radio.webox.js`），不捆绑任何第三方影视站源；支持手动导入 MacCMS JSON/XML、WeBox JS/加密脚本、M3U/Xtream 直播源。
- **双空间隔离**：支持第一空间与私密空间独立数据源、收藏、历史与下载目录隔离。
- **双版本运行模式**：
  - **便携版（Portable）**：根目录包含 `.portable` 标记，数据默认存放在 `<软件目录>\data\`，路径配置保存在 `paths.json`，解压即用。
  - **安装版（Installer）**：通过 `Setup.exe` 安装到系统或用户目录，数据自动隔离保存在 `%LOCALAPPDATA%\MeiHaoTime`，升级与卸载均不丢失个人数据。
- **应用内检查更新**：设置 → 关于内置检查更新（已指向 `xymei144/meihao-time` Releases），支持国内加速镜像回退、SHA-256 校验与一键升级重启。
- **问题反馈**：设置 → 关于已内置腾讯文档反馈跟踪表入口，并支持一键复制已脱敏 URL 的运行诊断信息。

## 目录结构

```text
meihao-time/
├─ src/MeiHaoTime/             .NET 8 WinForms + WebView2 宿主与前端 wwwroot
├─ packaging/
│  ├─ build-release.ps1        一键编译 win-x64 独立包、生成便携版 ZIP / 安装版 EXE / latest.json
│  └─ setup.iss                Inno Setup 6 安装包脚本
└─ .github/workflows/
   └─ release.yml              推送 v* 标签自动打包并发布到 GitHub Releases
```

## 本地构建与打包

环境要求：Windows 10/11、`.NET 8 SDK`、打包安装版需 `Inno Setup 6`（`ISCC.exe`）。

```powershell
# 一键生成便携版 ZIP、安装版 Setup.exe 与 latest.json（输出到 release/）
pwsh -NoProfile -ExecutionPolicy Bypass -File packaging/build-release.ps1
```

推送版本标签即可触发 GitHub Actions 自动构建并上传 Release 附件：

```bash
git tag v0.4.0
git push origin v0.4.0
```

## 问题反馈

- 腾讯文档《软件问题反馈跟踪表》：<https://docs.qq.com/smartsheet/DZWNtbGVSdHFTaFRM>
- 建议先在软件 **设置 → 关于** 点击 **「复制诊断信息」**，再点 **「提交问题」** 粘贴提交。
