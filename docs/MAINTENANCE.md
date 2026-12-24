# 常驻运行与维护要求

建立时间：2026-12-24 23:20
适用范围：Orbis × WorkBuddy 云服务中继的云端站、本机 Windows 托盘软件与 Host。

## 1. 总原则（必须遵守）

1. **三处常驻，谁都不要关闭**：云端纯 Relay 站点、本机托盘启动器（`launcher.js`）、本机 Orbis Host 均保持运行；任何修改、调试、升级完成后必须立即恢复运行，不允许停在「已停止 / 待重启」状态。
2. **不换公网入口**：云端只保留同一个纯 Relay 站，域名与 sharecode `MHBBZRMUZK` 不变；本机 `~/.orbis/config.json` 的 `relayUrl` 保持 `wss://orbis-relay-wb.app.workbuddy.host`，不放 sharecode 或路径。
3. **轻量优先**：本机界面坚持纯 Win32/GDI，不引入 Electron / WebView / Qt；任何新增常驻组件需说明内存开销。
4. **改完即验**：每次改动后检查托盘角标颜色、Host 日志 `relay connected` 与云端站可用性，确认三层都在线才算完成。

## 2. Windows 软件（已安装就绪）

| 项目 | 位置 |
| --- | --- |
| 程序目录 | `tray/` |
| 主程序 | `tray/launcher.js`（托盘 + 角标 + 状态面板 + Host 守护） |
| 看护进程 | `tray/guard.js`（极轻量，与主进程互保） |
| 自定义图标 | `tray/orbis.ico`（64×64，`node tray/make-icon.js` 可重建） |
| 无窗口启动脚本 | `tray/start-hidden.vbs` |
| 快捷方式生成 | `tray/make-shortcut.js`（`node tray/make-shortcut.js` 可重建） |
| 桌面快捷方式 | `C:\Users\fox\Desktop\Orbis Host.lnk` |
| 开始菜单快捷方式 | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Orbis Host.lnk` |
| 开机自启快捷方式 | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Orbis Host.lnk` |

托盘图标右下角角标：绿=已连接、黄=重连中、红=离线；有活跃会话时显示数字。双击或右键展开状态面板（Host ID、分享码、云端 Relay、活跃会话、日志尾部、复制配对码、隐藏到托盘、退出后台）。

### 2.1 自动恢复机制（三层）

| 层级 | 机制 | 恢复时间 |
| --- | --- | --- |
| Host 崩溃 | `launcher.js` 的 `spawnHost()` 监听 `exit`，2s→30s 指数退避重启 | 2~30 秒 |
| 托盘主进程异常死亡 | `guard.js` 每 3 秒读 `~/.orbis/tray.lock` 检查 PID，死亡即 `detached + windowsHide` 拉起新 launcher；主进程每 2 秒反向看护 guard | ≤ 3 秒 |
| 注销 / 重启电脑 | Startup 文件夹的 `Orbis Host.lnk` 登录时自动无窗口启动 | 登录即起 |

单实例锁：`~/.orbis/tray.lock`（主进程）与 `~/.orbis/tray-guard.lock`（看护进程）。重复启动会自动退出，不会叠开多个托盘。通过托盘「退出后台」是**主动退出**，会先终止 guard 再释放锁，不会被自动拉回；任何其他方式导致进程消失均视为异常并自动恢复。

内存基线（实测）：launcher 约 54 MB + guard 约 48 MB + Host 约 60~80 MB；无 Electron/WebView/Qt。看护诊断日志：`~/.orbis/guard.log`（记录启动与每次拉起）。

自恢复实测（2026-12-24 23:23）：强杀 launcher PID 32056 → guard PID 3300 在 3 秒内拉起新 launcher PID 2396，`tray.lock` 自动更新，进程存活。

### 2.2 日常检查命令

```bash
# 锁与进程
cat "$USERPROFILE/.orbis/tray.lock"; echo
cat "$USERPROFILE/.orbis/tray-guard.lock"; echo
tail -15 "$USERPROFILE/.orbis/host.log"

# 云端站是否真正在线（不要用 /healthz 判断，它只是网关 Pod alive）
curl -s -w "\nHTTP %{http_code}\n" -H "X-Share-Code: MHBBZRMUZK" \
  "https://orbis-relay-wb.app.workbuddy.host/v1/diag"
```

## 3. 云端站维护要求

- 云端部署目录：`orbis-workbuddy-relay/relay/`，单端口 Node HTTP+WS，入口 `server.js`，依赖 `ws`。
- **不要取消发布 / 不要删除应用 / 不要关闭站点**；云端只按 `hdr.to` 转发加密帧，零知识、不解密、不充当客户端。
- 发布工具以 `directory` 决定目标应用；对同一目录重新发布会覆盖原链接、保持域名不变，不会另起新站。发布前需用户当次明确要求。

### 3.1 已知平台限制（2026-12-24 实测）

WorkBuddy 客户端升级到 5.13.2 后，原站点 `orbis-relay-wb.app.workbuddy.host` 返回 404「该应用尚未发布，或者发布已被作者取消」。尝试原位恢复时发布工具返回 `SITES_APP_NOT_FOUND`（`retryable: false`）：

> 这个目录之前发布到的应用（`wbapp_vjbiRJzQ6oI4qFASjhGM0m`）已不存在（可能已在「设置—数据管理—应用」中删除），本次没有发布任何内容。为避免悄悄更换分享链接，已删除的应用不会自动重建，原来的分享链接也无法恢复，这个目录也不能再发布。如果要重新上线（会得到一条新的分享链接）：
> 1. 把项目文件复制到一个新的目录；
> 2. 删除 新目录里的 `.wbapp_vjbiRJzQ6oI4qFASjhGM0m.genie` 和 `.workbuddy/applications.yaml` 这两个文件；
> 3. 在新目录中新开一个任务，再发布。
> 如果你确认没有删除过这个应用，可能是服务暂时异常，可以过一会儿再试一次。

按平台规则，未获用户明确指令时**不自行复制目录、不删除标记文件、不发布新目录**。若用户确认要重新上线，严格按上述 1→2→3 顺序执行，并把新 sharecode 同步到 `~/.orbis/config.json` 与 `tray/launcher.js` 的 `DEFAULT_SHARE_CODE`，再重新生成桌面/开始菜单/Startup 快捷方式（状态面板与角标读的是同一份配置）。

- `/healthz` 的 200 仅为平台网关 `Pod alive`，不能作为站点在线判据；必须用 `/v1/diag` + `X-Share-Code` 或 `/v1/runtime` WS 升级验证。

## 4. 修改后恢复清单

1. 云端站在线：`/v1/diag` 带 `X-Share-Code` 返回 200（若应用已被平台删除，按 3.1 处理，不静默换站）；
2. 本机常驻：`node tray/launcher.js`（或双击桌面 `Orbis Host.lnk`），确认 `tray.lock` 与 `tray-guard.lock` 均有存活 PID；
3. Host 日志出现 `relay connected`，托盘角标转绿；
4. 确认 Startup 快捷方式仍在 `%APPDATA%\...\Startup\Orbis Host.lnk`，保证下次登录自启；
5. 若改过 App / Host 二维码协议，同步 `app/patches/orbis-workbuddy-autoconnect.patch` 与 GitHub 仓库。
