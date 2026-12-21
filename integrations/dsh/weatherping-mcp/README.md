# WeatherPing DSH MCP bundle

这个纯配置 bundle 将 DSH 连接到**已经运行**的 WeatherPing daemon，不会启动第二个服务进程，也不需要加入 pnpm workspace。

## 启动服务

当前默认开发地址为 `http://127.0.0.1:60968/mcp`：

```bash
pnpm weatherping serve --port 60968
```

若服务已经运行，不要重复启动。可通过以下命令检查：

```bash
curl -fsS http://127.0.0.1:60968/healthz
```

需要更换地址时，在启动 DSH Host 前设置 `WEATHERPING_MCP_URL`。例如：

```bash
export WEATHERPING_MCP_URL=http://127.0.0.1:8790/mcp
```

macOS 图形界面直接启动的 DSH 不一定继承 shell 环境；此时请修改 bundle 中的默认 URL，或从具有该环境变量的环境启动 DSH。

## 安装与验证

1. 在 DSH 中打开 **Plugins → Add plugin**，选择本目录。
2. 安装并启用后，新建一个会话。
3. 对助手说“查询 WeatherPing 当前状态”。

工具以 `mcp__weatherping__` 为前缀，例如：

- `mcp__weatherping__weatherping_status`
- `mcp__weatherping__weatherping_set_location`
- `mcp__weatherping__weatherping_rule_upsert`
- `mcp__weatherping__weatherping_rule_patch`
- `mcp__weatherping__weatherping_rule_toggle`

可以继续用自然语言完成“设地点 → 建规则 → 试算 → 修改 → 暂停/恢复 → 查看状态”。读取 `weatherping://state` 资源可检查实时内存快照。

## 桌面主动通知

本 bundle 只提供 MCP 工具和资源连接，不负责桌面弹窗。需要 macOS/Windows 系统通知时，请同时安装同级的 [weatherping-notifier](../weatherping-notifier/README.md)；它通过 daemon 的本地通知事件流工作，无需 Webhook。安装后可用本 bundle 的 `weatherping_test_notify` 发送测试消息，并以实际看到系统弹窗为确认依据。

## 鉴权与权限

未设置 `WEATHERPING_MCP_TOKEN` 时，WeatherPing 仅应在本地回环地址监听，无需请求头。若服务启用了 Token，在 `cordis.patch.yml` 的 `config` 下添加：

```yaml
headers:
  Authorization: !!js '`Bearer ${process.env.WEATHERPING_MCP_TOKEN}`'
```

不要把真实 Token 提交到仓库。DSH Host 必须能读取该环境变量。

如果 MCP 写操作出现 `EPERM`，请为 **WeatherPing 服务进程**设置可写的数据目录。先停止当前进程（通常按 `Ctrl+C`），再用原端口原地重启；不要在旧进程仍运行时重复执行启动命令：

```bash
pnpm weatherping serve --port 60968 --data-dir /absolute/writable/path
```

确认新进程健康后再继续调试：

```bash
curl -fsS http://127.0.0.1:60968/healthz
```

停用 bundle 只会移除 DSH 中的 MCP 工具和资源连接，不会停止 WeatherPing，也不会删除 `snapshot.json`。
