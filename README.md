# 职业洞察 · DSH 插件（dsh-job-insight）

**职业洞察是安装在 DeepSeek Harness 里的求职助手。** 上传并保存简历、确认采集范围后，它会根据你的目标岗位、城市和技能生成检索方向，从公开招聘信息中收集职位并整理成本地职位库。你可以在 DSH 里查看求职数据总览，按城市、薪资、学历、经验筛选岗位，进行关键词或语义检索，记录投递进度并人工核验招聘链接；后台还可以每天按已保存简历自动更新岗位。

> 当前目标版本：**DSH 0.4.0-rc.1（Windows）**。本项目是社区插件，不是 DeepSeek 官方产品。

## 数据来源与免责声明

- **公开招聘页面**：插件通过公开搜索和公开网页抓取获取职位信息。具体来源取决于搜索结果，可能包括企业招聘页面、招聘平台或职位聚合页面。它**不是企业官网 API**，不保证只命中企业官网，也不保证结果完整或实时。
- **香港劳工处 jobs.gov.hk**：读取该网站公开发布的职位卡片，作为香港职位的补充来源。
- 插件不会登录招聘网站账号，也不会绕过验证码、付费墙或其他访问控制；被验证码、登录页或反爬页面拦截的内容会被跳过。
- 职位标题、公司、城市、薪资、学历、经验、职位描述等信息均由公开页面整理得到，可能与原页面不一致、缺失或过时，请以原始招聘页面为准。网页与职位内容的版权归原网站或原作者所有，本插件仅进行检索、整理和展示。使用本插件获取或使用职位信息时，请遵守目标网站的服务条款、robots 规则及适用法律。
- 简历、配置和职位库保存在本机 MongoDB 与 Chroma 中。配置 DeepSeek API 时，生成检索计划或辅助抽取可能会把相关文本发送给你配置的模型服务；未配置时使用本地规则兜底。插件作者不会接收你的简历或职位数据。
- 本项目与 DeepSeek、各招聘网站及香港劳工处没有官方合作或授权关系。

## 许可说明

本项目采用 **源码可见（source-available）** 授权，**不是 OSI 认可的开源软件**：

- **个人 / 非商业用途：免费使用、修改、分发**，依据 [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0)。
- **商业用途：不免费**，需要另行取得版权持有人的书面商业授权。
- **Anthropic / Claude 限制**：禁止 Anthropic PBC 及其关联方、代理方使用，也禁止用于开发、训练、评测或运营 Claude 品牌的产品/模型/服务，或作为 Claude Code 插件、Claude skill、Claude MCP server 等 Anthropic 产品的一部分使用。
- 完整条款以仓库中的 [LICENSE](LICENSE) 为准；第三方组件仍受各自许可证约束，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。以上不是法律意见，商业使用前请自行确认合规性。

## 功能

- **原生左侧栏入口**：`sidebar.panellist` 注册「职业洞察」，不是全屏遮罩。
- **原生主面板**：`main` keyed 槽位打开门户；左侧 DSH 导航与会话列表保持可见，可随时点「返回对话」回到原 DSH 会话。
- **门户内嵌**：复用现有 Vue3 + Element Plus 门户，内嵌时使用紧凑单行导航并自动换行。
- **能力学院**：新增一级菜单「能力学院」，下设「能力总览 / 课程学习 / 刷题练习 / 内容管理 / 每周评语」五个二级页；根据简历同步或手动添加目标岗位（同步时自动归并同一岗位的不同称谓，如“前端开发工程师（外援）”与“前端开发工程师”；手动新增/编辑岗位时可根据岗位名称自动获取建议技能，来源为岗位能力规则与 GitHub Roadmap，规则未命中时可用 AI 补充，界面展示来源、推荐理由和技能标签，用户可自由修改、删除或添加后再保存）；不假定用户是计算机专业：根据教育经历中的学位与专业在备选列表自动推荐对应岗位，覆盖数据与 AI、计算机、法学、医学护理、药学、教育、文学传媒、外语外贸、机械土木、化工材料、生物食品、物流旅游、心理人力、行政、金融会计、设计艺术、体育等方向，专业不在规则表时提供管培/运营/行政通用备选；用户可编辑或删除，删除后会记录并在后续同步时不再自动推荐；学习范围不限于简历：生成时会联网检索公开面经与学习资料，技术岗位读取 GitHub `developer-roadmap` 的能力主题并检索高星开源课程和开源题库，非技术岗位不套用前端 Roadmap、不强行生成编程题；支持分节生成课程（随堂练习 + 课后练习；课时数可选默认4/5/8/12节，若模型实际规划少于所选节数不会硬凑，会在任务日志、任务警告和提示消息中说明；课程分级可选初级/中级/高级，讲义深度与题目难度按所选等级生成；同一岗位的初级、中级、高级是彼此独立的课程，可同时保留、分别生成、分别扩充和分别删除，切换难度不会覆盖已有课程），导入带来源的开源 Q&A（只从有明确宽松许可证（MIT/Apache-2.0/BSD/ISC/CC-BY/CC0/Unlicense/MPL-2.0）的仓库导入，无许可证或许可证不兼容的仓库自动跳过；已接入 MIT 许可的 lydiahallie/javascript-questions（JavaScript 选择题）与 sudheerj/reactjs-interview-questions（React 面试问答），单次最多导入 80 题、单角色上限 160 题；导入题保留来源仓库/星标/许可/链接）、本地题库与确定性判分；题型支持单选、多选、判断、填空、简答、编程（填空支持多空、多个可接受答案、忽略大小写与空格并按空计分）；内容管理提供题型分布、勾选批量删除、批量修改阶段/难度、追加标签，以及按当前筛选（岗位/题型/阶段）整体删除；刷题练习提供「技能专项练习 / 错题本 / 全部题库」入口：技能专项按题目技能标签分类，每次可选 5 / 10 / 15 / 20 道随机抽取，已作答过的题自动排除不再进入新题随机池；最近一次作答仍错误的题会自动进入错题本，可按 5 / 10 / 15 / 20 道随机错题强化，答对后自动移出错题本；每个技能卡片和每种题型都提供「获取更多…」按钮，可按当前岗位与所选技能/题型定向补充专项题：公开版从许可证白名单内的 GitHub 开源题库、公开检索资料与 AI 定向出题，且只导入许可证明确的宽松许可来源；本地自用可在仓库外挂载本地题库脚本合并本地补充题，不上传；每道错题提供「AI 解析」按钮，基于最近一次错误作答详细分析错在哪里、缺少哪些知识点、怎么加强和关键要点，默认优先本地 Ollama qwen3:8b，本地失败或返回结构不合规时自动回落 DeepSeek，并按作答缓存结果；刷题页与课程学习页支持「向 AI 提问」（基于当前题目或课时上下文，支持快捷问题）以及「获取更多题目」「获取更多知识点」按钮，追加模式不会覆盖已有课程/题目/学习进度；能力掌握度按作答结果动态计算，能力总览除技能掌握列表外，另设按岗位切换查看的「岗位能力雷达」：以该岗位实际技能为雷达轴，显示每项技能掌握度（0–100）、作答次数、综合掌握度与已练技能数；无练习记录时显示待练习提示，练习后按真实作答动态更新；周评语按 ISO 周缓存，默认先尝试本地模型、不可用时回落到 DeepSeek 或规则生成。
- **初始化向导**：MongoDB 安装引导、Python 依赖告知、硬件规则推荐本地模型（可选）、内网访问默认关闭、采集范围确认。
- **职位获取**：根据已保存简历生成搜索计划（DeepSeek 或规则兜底），依次执行官网 Hunter、入库、香港劳工处 `jobs.gov.hk`、向量化。
- **门禁与安全**：必须存在已保存简历且已确认采集范围；`autoCollect=false` 时不会自动执行；本机服务默认仅监听 `127.0.0.1`，CORS 与写请求来源校验收窄到 DSH 与本机门户来源。

## 环境要求

- Windows 10/11
- DSH `0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`）
- Node.js 22+（DSH 桌面端自带运行时可复用；独立运行需要 Node）
- Python 3.11+（简历 PDF/DOCX 解析、职位采集与向量化）
  - 依赖包括 `pypdf`、`pdfminer.six`、`python-docx`、`requests`、`playwright`、`openai`、`pymongo`、`beautifulsoup4`、`chromadb`、`sentence-transformers`
- MongoDB（本机 `mongodb://127.0.0.1:27017/job_data`；首次可用向导下载安装）

## 安装

### 方式 A：克隆仓库后让 DSH 安装本地目录（推荐）

```powershell
git clone https://github.com/trun2DustSankInCity/dsh-job-insight.git
```

在 DSH 插件页选择添加本地插件，指向克隆目录；或使用 DSH CLI（把路径替换为你本机路径）：

```powershell
dsh plugin --profile desktop add "D:\path\to\dsh-job-insight"
```

如果系统 PATH 中没有 `dsh`，请使用 DSH 安装目录下的 CLI，例如桌面端自带 CLI 的可执行文件。安装后从 DSH 左侧主导航点击 **职业洞察**。

### 方式 B：使用本地打包文件

```powershell
npm pack
dsh plugin --profile desktop add ".\dsh-job-insight-0.6.0.tgz"
```

离线包也可以直接在 DSH 插件管理器中选择添加本地文件。

## 首次使用

1. 打开左侧 **职业洞察**，点击工具栏 **初始化向导**。
2. 确认 MongoDB、Python、本地模型（可选）与内网访问设置。内网访问默认关闭。
3. 在「职业信息获取（后台能力）」卡片确认采集范围；确认后可选择是否开启每日自动获取。
4. 在「我的简历」上传并**保存**简历；只有已保存到数据库的简历才算数，浏览器草稿不算。
5. 有已保存简历且已同意采集范围后，后台可在每天 `08:00` 后自动获取（实际检查周期为 10 分钟，仅 DSH/插件服务运行时执行）。

## 职位获取流程

1. **简历门禁**：读取 MongoDB `resumes` 的 `key=default`；`rows` 非空或关键画像字段非空才算已保存。
2. **搜索计划**：优先调用 DeepSeek 根据画像生成目标岗位、城市与查询词；无 Key 或失败时使用规则计划。
3. **官网 Hunter**：按查询抓取搜索结果页与职位页面，优先用 DeepSeek 抽取，失败时回退页面正文规则；会过滤验证码、登录页与反爬壳页。
4. **入库**：规则抽取城市、经验、学历、薪资、公司、正式/实习类型，以 URL 唯一索引 upsert 到 `job_listings`；按内容哈希判断是否需要重新向量化，旧记录保留首次 `crawl_date`。
5. **香港劳工处**：抓取 `www2.jobs.gov.hk` 公开招聘卡片，按搜索计划方向过滤并直接入库。
6. **向量化**：本地 `all-MiniLM-L6-v2`（离线缓存）编码职位文本，写入 `%DSH_HOME%/job-insight/workspace/chroma_db` 的 `job_vectors` 集合，并标记 `is_vectorized`。

说明：官网 Hunter 目前基于公开搜索与页面抓取，不保证只命中企业官网；招聘网站的反爬与验证码会影响产出数量。请遵守目标网站的服务条款、robots 规则与适用法律，合理设置频率并自行承担采集合规责任。

## 配置、数据与日志

- 数据：本机 MongoDB `job_data`（职位、标记、简历等）
- 配置：`%DSH_HOME%\job-insight\config.json`（如 `autoCollect`、`collectionConsent`、`lanAccess`）
- 服务日志：`%DSH_HOME%\job-insight\service.log`
- 运行工作区：`%DSH_HOME%\job-insight\workspace`（`search_plan.json`、`raw_jobs.json`、`chroma_db` 等）
- 服务端口：优先 `8787`，被占用时自动选择 `8788` 等空闲端口；浏览器端通过同源 `/api/job-insight/runtime` 获取实际端口
- API Key：不在仓库中提供任何 Key；在运行 DSH 的环境中配置 `DEEPSEEK_API_KEY`（可选，用于 AI 计划与抽取；没有时使用规则兜底）
- 能力学院数据：同一 MongoDB 的 `learning_roles`、`learning_courses`、`learning_lessons`、`learning_questions`、`learning_attempts`、`learning_analyses`（错题 AI 解析缓存）、`learning_lesson_progress`、`learning_weekly_reports`、`learning_jobs` 集合，按角色缓存 6 小时研究资料的 `learning_research`，以及记录用户删除过的自动推荐岗位的 `learning_role_dismissals`；可在「内容管理」页面查看、编辑和删除
- 能力学院模型配置：`ACADEMY_LLM_PROVIDER=deepseek|local` 可强制指定课程/题库/周报使用的模型提供方；未设置时课程与题库优先 DeepSeek，周报与错题 AI 解析优先本地 Ollama `qwen3:8b`，再回落到 DeepSeek 或规则生成；错题解析可用 `ACADEMY_ANALYSIS_LOCAL_TIMEOUT_MS`（默认 120000）、`ACADEMY_ANALYSIS_TIMEOUT_MS`（默认 60000）、`ACADEMY_ANALYSIS_MAX_TOKENS`（默认 1500）调整。编程题答案与测试用例在生成时保存，作答时只做本地确定性判分，不重复消耗 token
- 能力学院开源资源：生成任务会匿名访问 GitHub API（可选设置 `GITHUB_TOKEN`/`GH_TOKEN` 提高速率上限）检索 `developer-roadmap`、开源课程和面试题库；README/题库文章优先从 jsDelivr 与 `raw.githubusercontent.com` 下载，减少占用 API 配额；研究资料按角色缓存 6 小时（设置 `ACADEMY_REFRESH_RESEARCH=1` 可强制刷新）；导入题库前会通过 GitHub API 校验仓库许可证，只导入许可证在宽松许可允许列表内的内容，许可证未知（null/NOASSERTION）或为 AGPL 等不兼容许可的仓库一律跳过；导入的题目保留原始仓库、星标、许可与链接，课程参考来源也会记录 Roadmap/开源课程来源。GitHub 访问受网络与速率限制，失败时自动降级为内置 Roadmap 核心主题、公开网页检索和模型生成

## 前端源码与构建

门户与能力学院的前端源码位于 `client/`（Vue 3 + Vite + Element Plus + ECharts），构建产物输出到 `service/portal-dist/`：

```powershell
cd client
npm ci
npm run build
```

更新前端后需要重新构建 `service/portal-dist`，再重新加载 DSH 插件。插件离线包只包含构建后的 `service/portal-dist`，不包含 `client/node_modules`。

## 测试

测试不会写生产 `job_data`，使用唯一测试库、临时 `DSH_HOME`、临时 Chroma 和随机端口，结束后自动清理。运行测试需要本机 MongoDB、Python 依赖，并会访问外网；离线或依赖缺失时测试会失败，这属于环境问题。

```powershell
# 夹具隔离测试（夹具 + 真实香港接口 + 真实向量模型）：39 项断言
node .\scripts\test-collection-isolated.mjs

# 真实外网隔离测试（真实搜索、真实页面、真实香港接口、真实向量模型）：13 项必过 + 1 项外部条件
node .\scripts\test-collection-real-isolated.mjs
```

测试覆盖：自动获取关闭不触发、已确认但自动关闭仍可手动运行、同一天保存简历后补跑、失败最多重试一次、官网失败时跳过入库/向量化避免旧文件重入、幂等入库、反爬页过滤、Chroma 计数等。真实外网测试中「官网 Hunter 本轮至少产出 1 条」属于外部条件：招聘站可能返回验证码/登录页，被过滤后合法地得到 0 条，此时该断言记为 `SKIP` 而不算失败；香港接口、入库、向量化、日统计与配置不变等断言仍必须通过。官网 Hunter 的确定性抽取由夹具测试覆盖。

## 目录结构

```text
index.js / client.js         Host / Client 半侧（端口发现、主面板、工具栏）
cordis.patch.yml             DSH 组合包 patch
locale/                      中英文插件标题与描述
service/index.js             内置 Express 服务
service/academy.js           能力学院后端（岗位、课程、题库、判分、能力评估、周报）
service/collection.js        调度、门禁、搜索计划与流水线编排
service/setup.js             初始化协助接口
service/embed.css/js         DSH 内嵌模式页头与路由桥接
service/skills/              Python 采集、入库、向量化技能
service/portal-dist/         编译后的 Vue 门户静态资源
client/                      门户与能力学院前端源码（Vue 3 + Vite）
scripts/                     隔离测试脚本
```

## 安全与隐私

- 简历、配置和职位库保存在本机 MongoDB 与 Chroma；配置 DeepSeek API 时，生成检索计划或辅助抽取可能会把相关文本发送给你配置的模型服务，未配置时使用规则兜底；插件作者不接收你的简历或职位数据。
- 不包含 API Key、`.env` 或硬编码凭据；所有可选 Key 均在运行时从环境变量读取。
- 内网访问默认关闭；开启后同网段设备可读写数据（无登录），只建议在可信专用网络使用。
- 能力学院的编程题会在本机直接启动 Python / Node.js 子进程运行用户提交的代码（带单个用例 5 秒超时与临时工作目录），**不是安全沙箱**；仅应在本机可信环境使用，不要粘贴或运行来源不明的代码。
- 能力学院联网检索与生成会把目标岗位、技能和检索词发送给公开搜索页面及配置的模型服务；生成内容仅供参考，请以原始资料与招聘页面为准。
- 能力学院会从 GitHub 读取公开仓库的 README 与路线图主题，并把少量开源题库问答导入本地题库；导入前会校验仓库许可证，只接受明确宽松许可（MIT/Apache-2.0/BSD/ISC/CC-BY/CC0/Unlicense/MPL-2.0）的仓库，无许可证或 AGPL 等不兼容许可的仓库不会导入；题目保留来源仓库、星标与许可信息，第三方题库的许可与版权声明见 `THIRD_PARTY_NOTICES.md` 与 `THIRD_PARTY_LICENSES/runtime-question-banks.txt`，使用或再分发前请自行核对上游许可证。
- 发现安全问题请通过 GitHub 仓库的私密安全问题渠道联系，不要在公开 issue 中粘贴简历或数据库内容。

## 联系作者

- 昵称：**成尘沉城**
- 微信：**TheJesterOfDeath**（添加好友请备注来意，例如“插件反馈”“问题咨询”或“商业授权”）
- GitHub：[@trun2DustSankInCity](https://github.com/trun2DustSankInCity)

商业授权、合作、问题反馈或安全事项均可通过以上方式联系。涉及简历、数据库、API Key 或其他敏感信息时请先私聊说明，不要发送在公开 issue 中。

## 致谢与许可

- 许可证：[LICENSE](LICENSE)（PolyForm Noncommercial 1.0.0 + Anthropic/Claude 限制）
- 第三方组件：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- 本项目与 DeepSeek、各招聘网站及香港劳工处没有官方合作或授权关系；DSH 名称仅用于说明兼容目标。
