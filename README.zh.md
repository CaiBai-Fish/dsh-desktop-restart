# dsh-desktop-restart

[English](README.md) · [简体中文](README.zh.md)

为官方 DSH 桌面客户端提供重启与开机自启的插件。

## 背景

官方桌面客户端的正式构建没有用户可见的重启入口，退出后需要重新打开客户端，修改插件或配置后尤其不便；开机自启也需要手动维护系统启动项。本插件在客户端内补充这两项能力。

## 功能

- **重启客户端**：侧边栏底部提供“重启”按钮。首次点击进入确认状态，5 秒内再次点击执行；有任务运行时提示加粗说明会被中断。
- **开机自启**：设置 → 通用中提供开关，用于添加或移除当前用户的登录启动项。
- **斜杠命令**：在命令面板执行 `/restart-desktop` 重启客户端。

## 安装

前提：Windows 上的 DSH 桌面客户端，以及随客户端提供的 pnpm。

1. 将插件放入任意目录，例如 `E:/sourse/plugins/dsh-desktop-restart`：

   ```powershell
   git clone https://github.com/CaiBai-Fish/dsh-desktop-restart.git E:/sourse/plugins/dsh-desktop-restart
   ```

2. 将其加入 desktop profile 依赖：

   ```powershell
   cd $env:USERPROFILE\.dsh\profiles\desktop
   pnpm add link:E:/sourse/plugins/dsh-desktop-restart
   ```

   或手动建立目录联接：

   ```powershell
   New-Item -ItemType Junction `
     -Path $env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-desktop-restart `
     -Target E:\sourse\plugins\dsh-desktop-restart
   ```

3. 在 profile 的 `package.json` 中，将 `dsh-desktop-restart` 加入 `dsh.profile.bundles` 数组：

   ```json
   {
     "dsh": {
       "profile": {
         "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-desktop-restart"]
       }
     }
   }
   ```

4. 重启一次客户端以加载插件。

## 使用

### 重启客户端

侧边栏底部的“重启”按钮：

- 第一次点击进入确认状态，按钮变红；5 秒内再次点击执行，超时自动取消。
- 存在运行中的回合或后台任务时，确认提示会说明这些任务将被中断。
- 应用完全退出后，由资源管理器从安装目录重新启动；会话、设置与工作区保存在磁盘上。

也可以执行斜杠命令 `/restart-desktop`，2.5 秒后重启。

### 开机自启

设置 → 通用 → “开机自启”：

- 打开开关会在 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 中写入名为 `DeepSeek Harness` 的值，指向当前安装目录的客户端。
- 关闭开关会删除该值。
- 若已有同名值指向其他路径（例如客户端迁移了安装目录），行内会说明，切换一次即改写为当前路径。
- 仅影响当前用户，不修改其他启动项，不需要管理员权限。

## 实现

- `lib/index.js`（Host 侧）：注册路由与命令。
  - `GET/POST /api-desktop-restart`：查询重启能力与活动任务，安排重启。
  - `GET/POST /api-desktop-autostart`：查询并切换开机自启。
  - `/restart-desktop`：命令面板中的重启命令。
- `lib/client.js`（浏览器侧）：注册 `sidebar.footer.action`（重启按钮）与 `settings.general.item`（开机自启行）。

重启不能由 Host 直接派生的子进程完成：桌面壳把后端放在 job object 中，Host 被终止时其子进程会一并终止。因此 Host 启动一个短命的 PowerShell，由它通过 WMI（`Win32_Process.Create`）创建批处理进程；该进程属于 `WmiPrvSE`，可以存活到 Host 退出之后，再结束客户端并重新启动。批处理以系统环境运行，不继承 `ELECTRON_RUN_AS_NODE`，并由 `explorer.exe` 启动客户端，与双击启动等价。

重启过程写入 `%USERPROFILE%\.dsh\logs\desktop-restart.log`。

## 限制

- 仅支持 Windows 桌面客户端。
- 重启等同于强制退出：不经过客户端的退出确认流程，运行中的任务会被中断。
- 开机自启仅对当前用户生效；值名固定为 `DeepSeek Harness`，同时安装多个客户端会互相覆盖。
- 若客户端以非默认参数启动（例如自定义 `--user-data-dir`），重启不会保留这些参数。

## 卸载

1. 从 profile 的 `dsh.profile.bundles` 与 `dependencies` 中移除本插件。
2. 删除 `node_modules/dsh-desktop-restart` 目录联接。
3. 如需清除登录启动项，在设置中关闭“开机自启”，或删除注册表项 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `DeepSeek Harness`。
4. 重启客户端。

## 开发

```powershell
node --test
```

目录结构：

```
dsh-desktop-restart/
  cordis.patch.yml      # bundle patch：向 profile 插入 Host 行
  lib/index.js          # Host 侧：路由、命令、重启与自启实现
  lib/client.js         # 浏览器侧：重启按钮与设置行
  test/                 # 单元测试
```

## 许可证

MIT
