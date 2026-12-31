# 安装与自测指南（DSH 桌面端 0.4.0-rc.1）

本指南面向从 GitHub 获取源码的普通用户。插件目录名以下记为 `<插件目录>`，请替换为你本机的实际路径。

- 兼容声明：`engines.dsh = "^0.4.0-rc.1"`
- 目标平台：Windows 10/11
- 运行环境：DSH 桌面端 `0.4.0-rc.1`、Node.js 22+、Python 3.11+、MongoDB（可由初始化向导协助安装）

## 一、安装 / 升级

1. 先卸载旧版 `dsh-job-insight`（如果之前装过）：

   ```powershell
   dsh plugin --profile desktop remove dsh-job-insight
   ```

   `dsh` 不在 PATH 时，请改用 DSH 安装目录下的 CLI 可执行文件。例如桌面端自带 runtime 的 `resources\runtime\cli\bin\dsh.cmd`。

2. 获取源码并安装：

   ```powershell
   git clone https://github.com/trun2DustSankInCity/dsh-job-insight.git
   cd dsh-job-insight
   npm install
   dsh plugin --profile desktop add "<插件目录>"
   ```

   也可以使用打包后的 tgz：

   ```powershell
   npm pack
   dsh plugin --profile desktop add ".\dsh-job-insight-0.8.2.tgz"
   ```

   或在 DSH 插件管理器中直接选择本地目录 / 本地包文件。

3. 确认已写入 desktop profile：

   ```powershell
   dsh --profile desktop --dump-config | Select-String "job-insight"
   ```

   应看到 `- id: job-insight` 和 `name: dsh-job-insight`。

> 如果 DSH 正在运行，安装/启用通常会通过 HMR 生效；若左侧仍未出现入口，请完全退出并重新打开 DeepSeek Harness 桌面端。

## 二、入口与页面布局

1. 左侧主导航（「插件」「自动化任务」附近，而不是底部）出现 **职业洞察**。
2. 点击后，右侧主区域打开原生主面板；左侧 DSH 导航和当前会话列表始终保留。
3. 顶部原生工具栏从左到右为：**返回对话**、标题、服务状态、**初始化向导**、**刷新**、**独立窗口**。
4. 点击 **返回对话**，或直接点击左侧任意会话/「新会话」，都会回到 DSH 对话页面；不会再有全屏遮罩挡住界面。
5. 门户页头会自动压缩为一行模块导航（隐藏重复的门户品牌）；窗口较窄时导航项自动换行，全部模块仍可点。

## 三、首次使用（初始化向导）

点击工具栏「初始化向导」（工具栏会打开门户的 `#/setup?from=menu`）后，在主面板内完成：

1. **MongoDB 数据库**：本机已有则直接连接；没有时按提示选择安装目录并从 MongoDB 官方源下载（约 810MB，自动校验 SHA256、解压、配置仅本机监听并启动）。
2. **Python 运行环境**：显示版本与依赖缺失告知；用于简历 PDF/DOCX 解析、职位采集与向量化。
3. **本机硬件与本地模型（可选）**：显示 CPU/内存/显卡/磁盘与规则推荐；不调用大模型，可选择安装推荐模型或仅使用 DeepSeek API。
4. **内网访问（默认关闭）**：开启前弹出风险说明；开启后显示内网地址，可随时关闭。
5. **职业信息获取（后台能力）**：阅读采集范围（企业官网 Hunter + 香港劳工处 `jobs.gov.hk`），勾选确认后开启后台每日 08:00 自动获取；未保存简历时会跳过并提示。
6. **我的简历**：上传并保存简历。只有保存到数据库的简历才会触发搜索计划；浏览器草稿不算。

## 四、自测清单

1. **入口**：左侧主导航出现「职业洞察」并带图标；图标/标题/描述在插件管理页可读。
2. **打开面板**：点击入口后，左侧 DSH 会话列表仍在；右侧同时显示原生工具栏与门户内容，页面无横向溢出，页头没有按钮被截断。
3. **返回对话**：点击工具栏「返回对话」应回到原对话；打开面板后再点击左侧当前会话也应返回；不应残留任何覆盖层或锁死的页面状态。
4. **刷新与路由记忆**：进入「初始化向导」后点击「刷新」，仍停留在初始化向导；返回对话后重新点击「职业洞察」，应回到上次页面（同一标签页内，另存于 sessionStorage）。
5. **服务启动与端口**：默认优先 8787，被占用时自动选择 8788 或更高端口。插件工具栏应显示“服务已连接”，日志中记录实际端口。可在浏览器访问 `http://127.0.0.1:<实际端口>/api/health` 验证 `service=dsh-job-insight`。
6. **停用/卸载清理**：停用插件后，左侧入口消失；`%DSH_HOME%\job-insight\service.log` 出现 `service stopped with plugin lifecycle`，由插件启动的服务端口不再监听。
7. **崩溃自恢复**：结束由插件启动的 Node 服务进程后，稍等片刻日志应出现重启记录，面板状态恢复“服务已连接”。
8. **默认仅本机**：`Get-NetTCPConnection -LocalPort <端口> -State Listen` 的 `LocalAddress` 应为 `127.0.0.1`（不是 `0.0.0.0`）；在初始化向导开启内网后变为 `0.0.0.0`，关闭后恢复 `127.0.0.1`。
9. **来源保护**：从本机同端口门户访问和写入正常；任意第三方网页发起的跨域写请求应返回 403，无法读取跨域响应。Host 停用时日志应出现 `shutting down: host control request` 与 `service exited code=0`。
10. **门户主流程**：数据总览、职位筛选、我的简历、我的投递、人工核验；其中写操作可用测试库验证，不要在生产库上验证删除/采集等破坏性操作。
11. **采集逻辑隔离测试**：在插件目录执行 `node .\scripts\test-collection-isolated.mjs`。脚本会使用随机端口的独立服务、唯一测试库、临时 `DSH_HOME` 和临时 Chroma，验证自动获取关闭不触发、已确认且自动关闭时仍可手动运行、保存简历后当天自动补跑、失败重试一次、依赖跳过、幂等入库与向量产出，以及反爬登录页过滤；不会读写生产 `job_data`。
12. **真实外网隔离测试**：执行 `node .\scripts\test-collection-real-isolated.mjs`，使用真实搜索、真实网页抓取、真实香港劳工处接口和真实向量模型，但写入唯一临时测试库/临时 Chroma，不写生产 `job_data`。

测试依赖会访问本机 MongoDB 并可能下载模型；如果本机没有 MongoDB 或离线，隔离测试会失败，这属于环境问题，不会修改生产数据。

## 五、卸载

```powershell
dsh plugin --profile desktop remove dsh-job-insight
```

完全退出并重启 DSH 后入口消失；**不会删除 MongoDB 数据**（`job_data` 等仍保留在你本机），也不会卸载或停止你自己另外运行的任何门户程序。如需彻底清除运行数据，可手动删除 `%DSH_HOME%\job-insight` 目录，但请先确认其中没有需要保留的简历/配置。

## 六、脱离 DSH 单独启动（可选）

双击 `start.cmd`，然后浏览器打开 `http://127.0.0.1:8787/#/`（若 8787 被占用会启动失败，可设置 `PORT` 环境变量）。此方式不会注册 DSH 面板，也不提供原生「返回对话」按钮；需要已安装依赖并配置好 MongoDB。

## 七、常见问题

- **没有看到入口**：确认安装的是 0.8.2 或更新版本且已启用 `dsh-job-insight`；确认 DSH 为 0.4.0-rc.1 或兼容的 0.4.x。
- **仍显示旧的全屏页面**：客户端/浏览器仍缓存旧 bundle；刷新页面或重启 DSH。新版不会创建 `dsh-job-insight-overlay`。
- **服务连接失败**：查看 `%DSH_HOME%\job-insight\service.log`；确认 Node 服务能启动、8787 起至少 40 个端口内有空闲端口。错误态点“重试”会立即重新探测；Host 也会在约 15 秒后自动再尝试启动。
- **MongoDB 未启动**：在初始化向导点「测试连接」或按提示启动/安装；HTTP 服务本身仍会启动并显示向导。
- **真实采集/向量化失败**：查看向导中的 Python 缺失项并补齐；真实采集会访问外部站点并写入 `job_listings`，需用户主动确认。
- **采集没有产出**：官网 Hunter 依赖公开搜索与页面抓取，招聘网站的反爬/验证码可能拦截；香港劳工处渠道通常更稳定。可在日志中查看被跳过的页面。
- **许可证**：本项目为非商业免费、商业需授权，并含 Anthropic/Claude 使用限制；详见 [LICENSE](LICENSE) 与 [README](README.md)。
