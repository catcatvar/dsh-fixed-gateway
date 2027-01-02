# 透明代理（dsh-fixed-gateway）

为 DSH Web GUI 提供一个固定的本机入口，并把固定访问 token 换成当前 DSH 进程的真实 token。

插件运行在 DSH Host 进程内，并带有一个浏览器侧的设置页面。不启动独立代理进程，不需要计划任务，也不需要扫描 DSH 进程内存。

## 兼容性声明

**透明代理声明适配所有 DSH 版本。**

当前仓库的开发与测试基线为 DSH `0.3.0-rc.5`；不同 DSH 版本的接口可能存在差异，欢迎反馈兼容性问题。

## 典型使用场景

透明代理可以作为电脑端 DSH 的固定入口，供浏览器和手机端 **DSH GO** 访问：

- **DSH GO 通过 SSH 远程连接电脑端**：在电脑端启用本插件并设置访问 token；打开 **DSH GO → 编辑主机 → 只连接**，把 **远端 DSH 端口** 填为 `13131`，把 **DSH 登录令牌** 填为透明代理的访问 token。这个模式只把连接转发到远端 `127.0.0.1` 的指定端口，不会启停或重启 DSH。这样 DSH GO 手机端就能访问电脑端的 DSH；电脑端 DSH 重启或内部端口变化时，固定入口保持不变。
- **局域网直连**：手机和电脑连接到同一个局域网时，在透明代理设置中把监听地址设为 `0.0.0.0`（或电脑的局域网 IP），然后在 DSH GO 或浏览器中访问 `http://<电脑的局域网IP>:13131/?token=<访问 token>`。局域网直连不需要经过外部中转，可以降低访问延迟、加快页面和静态资源加载；实际速度取决于 Wi-Fi、路由器和电脑本身。

<img src="https://raw.githubusercontent.com/catcatvar/dsh-fixed-gateway/main/docs/images/dsh-go-edit-host.jpg" alt="DSH GO 编辑主机：选择只连接，远端 DSH 端口填 13131" width="360">

*DSH GO 配置示意：只连接、远端 DSH 端口 `13131`、DSH 登录令牌填透明代理的访问 token。*

> 说明：本插件负责固定入口、访问鉴权以及 HTTP/WebSocket 转发，不负责建立 SSH 连接。SSH 的远程主机配置由 DSH GO 或你的 SSH 客户端完成，不同版本 DSH GO 的配置界面可能不同，请以当前版本的设置为准。

## 安装

这是一个 DSH 插件（bundle），不是独立运行的 HTTP 服务。

DSH 版本：适配所有 DSH 版本（见上方「兼容性声明」）。

### 从 npm 安装（推荐）

已发布的 npm 包：[`dsh-fixed-gateway`](https://www.npmjs.com/package/dsh-fixed-gateway)。

在 DSH 中把这个包作为 bundle 安装；使用 `plugin_manager` 工具时：

```text
install_bundle target=dsh-fixed-gateway
```

安装后插件默认启用。然后打开 DSH 的 **设置 → 透明代理**，设置访问 token，并按需调整监听地址和端口。

### 从源码安装

仓库不包含 `node_modules`。

1. 克隆仓库并安装依赖：

   ```bash
   git clone https://github.com/catcatvar/dsh-fixed-gateway.git
   cd dsh-fixed-gateway
   npm install
   ```

2. 在 DSH 中将本目录作为本地 bundle 安装。使用 `plugin_manager` 工具时，`install_bundle` 的目标写成 `link:<本目录的绝对路径>`，例如：

   ```text
   target=link:D:/GitHub/dsh-fixed-gateway
   ```

   安装后插件默认启用。

3. 打开 DSH 的 **设置 → 透明代理**，设置访问 token，并按需调整监听地址和端口。默认监听 `127.0.0.1:13131`。

## 工作方式

```
客户端 ──固定 token──▶ 插件监听的 127.0.0.1:13131 ──真实 token──▶ 本机当前 DSH
```

1. 客户端带固定 token 访问，插件把它替换成当前 DSH 的真实 launch token。
2. DSH 的响应（包括 `303` 跳转和 `Set-Cookie`）原样回传。
3. 插件把 `Host` / `Origin` / `Referer` 改写为固定入口地址；DSH 按这个固定 authority 签发 cookie，因此 DSH 重启换端口后 cookie 继续有效。
4. WebSocket 升级请求同样转发。

真实 token 通过当前版本的 `webserver/entry-url` 事件收集，只保存在内存中，不写入文件，也不出现在日志里。

## 配置

### 在软件设置中修改（推荐）

打开 DSH Web GUI → **账号菜单** → **设置** → **透明代理**；也可以从 **插件** → **透明代理** → 详情 → **配置** 进入同一个页面。这里可以修改：

- **监听地址**：默认 `127.0.0.1`，仅允许本机访问；`0.0.0.0` 表示监听所有 IPv4 网卡。只有确实需要局域网或外部直连时才这样设置，并自行承担暴露风险。
- **监听端口**：默认 `13131`。保存后 Host 插件会重新绑定监听；DSH 本身不重启。端口被占用时只会记录监听错误，不会退出 DSH。
- **访问令牌**：输入新的 token 后保存会立即生效；输入框不会回显当前值，留空表示不修改。

如果正在通过网关页面修改监听地址或端口，保存成功后该页面的连接可能会短暂断开；请用新的网关地址（例如新的 host 和 port）重新打开页面。

对外 token 以 DSH 设置系统的 `secret` 字段保存在插件配置中，设置页面和状态端点都不会返回它的值。

### 高级配置（插件条目的 `config`）

在插件条目的 `config` 中设置：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `host` | `127.0.0.1` | 监听地址，可在设置页修改。默认只允许本机访问。 |
| `port` | `13131` | 固定监听端口，可在设置页修改。 |
| `accessToken` | 未设置 | 机密字段，可在设置页设置；设置后优先于 `tokenRef` 对应的凭据。 |
| `tokenRef` | `DSH_GATEWAY_TOKEN` | DSH 凭据服务中的引用名。未设置 `accessToken` 时使用这里保存的对外访问 token。 |
| `authority` | 由 host/port 推导 | DSH 看到的固定 authority；默认回环或通配监听时使用 `127.0.0.1:<port>`。 |
| `verbose` | `false` | 是否输出每个请求的简要日志（不会记录 token）。 |
| `setupToken` | 未设置 | 可选的首次引导值：仅在 `tokenRef` 指向的凭据尚不存在时写入；已有凭据时不会覆盖。它本身是配置中的明文值，写入后建议删除。 |

对外 token 不写死在插件源码里。通过设置页设置的 token 存在 `accessToken`；升级前已有的 token 仍可通过 `tokenRef` 指向的 DSH 凭据工作。首次使用也可以通过 `setupToken` 写入凭据，或直接在 DSH 凭据设置中为 `DSH_GATEWAY_TOKEN` 设值；已有凭据不会被 `setupToken` 覆盖。新的 token 值至少需要 8 个字符。

## 访问

- 浏览器：`http://127.0.0.1:13131/?token=<固定 token>`
- 请求头：`X-Auth-Token: <固定 token>` 或 `Authorization: Bearer <固定 token>`
- 已持有 DSH cookie 的请求会直接透传，由 DSH 自己校验。

探活端点（不需要 token，只返回最小信息，不暴露上游端口）：

```
http://127.0.0.1:13131/_proxy/ping
```

状态端点（需要认证）：

```
http://127.0.0.1:13131/_proxy/status
```

状态端点返回实际监听地址、对外 authority、上游端口、真实 token 是否已加载、固定 token 是否已配置、请求计数、最近错误和最近一次上游 HTTP 状态码等；不会返回任何 token 值。`ok: true` 只表示网关自身可以响应，不代表上游 DSH 全链路健康。

## 排错

| 现象 | 检查 |
|---|---|
| 打开页面返回 401 | 确认 token 正确；在插件配置页重新输入并保存 token，或确认 `tokenRef` 对应凭据已经设置；查看 Host 日志里的 `[dsh-fixed-gateway]` 记录。 |
| 返回 503 / 502 | 看 `/_proxy/status` 的 `upstreamTokenLoaded`、`lastError` 和 `lastUpstreamStatus`；确认 DSH Web 服务仍在运行。 |
| 端口被占用 | 插件只记录监听错误，不会退出 DSH；释放端口，或在设置页换一个端口保存。 |

## 启停

- 插件启用时监听；DSH 退出或插件停用时释放端口并关闭连接。
- 不依赖 DSH 桌面版之外的自启项；DSH 启动并加载插件后即可用。
- 端口已被占用时只记录错误，不会让 DSH 退出；换一个端口或释放占用后重新加载插件即可。

## 安全提示

- 固定 token 等价于 owner 登录凭据，请使用强随机值。
- 默认只监听回环地址。通过 SSH 隧道转发时保持默认即可；只有确实需要局域网直连时才考虑改 `host`，并自行承担暴露风险。
- 日志和状态端点不会输出真实 token；源码中不包含 token 值。
- 访问 token 是 `accessToken` 机密字段时由 DSH 设置系统脱敏；不要把真实 token 提交到本仓库或写进 Issue。

## 开发与测试

```bash
npm test
```

`tests/smoke.mjs` 使用本机 `13133`、`13134` 端口，不需要 DSH 正在运行。可选的 `tests/live.mjs` 会访问一个正在运行的网关，通过环境变量提供测试 token 和地址（不要把 token 写入仓库）：

```bash
DSH_GATEWAY_TEST_TOKEN=<token> DSH_GATEWAY_TEST_BASE=http://127.0.0.1:13131 node tests/live.mjs
```

## 迁移

如果之前运行过提供固定入口的独立代理，请先停用它及其自启任务，再启用本插件并使用原端口 `13131`，避免端口冲突。

## 许可

[MIT](LICENSE) © catcatvar
