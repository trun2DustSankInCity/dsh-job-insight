# 第三方组件与许可声明

本项目（dsh-job-insight）自身代码采用仓库根目录 [LICENSE](LICENSE) 中的授权（PolyForm Noncommercial 1.0.0 + Anthropic/Claude 附加限制）。

以下第三方组件由本项目使用、引用或以编译产物形式分发，其版权与许可归各自作者所有。项目自身的许可条款不改变这些组件原有的许可义务。

## 一、前端编译产物

`service/portal-dist/assets/` 下的编译产物包含以下开源库。版本依据原 `job-insight-portal` 前端构建时的 `package-lock.json` 与已安装依赖核对（2026-12-31）：Vue 3.5.47、Vue Router 4.6.5、Element Plus 2.14.10、@element-plus/icons-vue 2.3.2、Apache ECharts 5.6.0、zrender 5.6.1、dayjs 1.11.23、lodash/lodash-es 4.18.1、lodash-unified 1.0.3、normalize-wheel-es 1.2.0、async-validator 4.2.5、@ctrl/tinycolor 4.3.2、@floating-ui/core 与 dom 1.8.1、@popperjs/core 2.11.8、@vueuse/core 15.0.0。

| 组件 | 用途 | 许可证 |
| --- | --- | --- |
| Vue 3 | 前端框架 | MIT |
| Vue Router | 前端路由 | MIT |
| Element Plus | UI 组件库 | MIT |
| Element Plus Icons（@element-plus/icons-vue） | 图标 | MIT |
| Apache ECharts | 图表 | Apache-2.0 |
| zrender | ECharts 渲染引擎 | BSD-3-Clause |
| dayjs | 日期处理 | MIT |
| lodash / lodash-unified | 工具函数 | MIT |
| normalize-wheel-es | 滚动处理 | BSD-3-Clause |
| async-validator | 表单校验 | MIT |
| @ctrl/tinycolor | 颜色处理 | MIT |
| @floating-ui / @popperjs | 定位计算 | MIT |

以及这些组件各自依赖的其他小型工具库（通常为 MIT / ISC / BSD）。完整许可证文本、版权声明与 Apache ECharts NOTICE 见 [THIRD_PARTY_LICENSES/frontend-npm.txt](THIRD_PARTY_LICENSES/frontend-npm.txt)。其中 `@vue/devtools-api@6.6.4` 与 `lodash-unified@1.0.3` 的安装包未附 LICENSE 文件，`package.json` 声明为 MIT，作者与许可证信息已在汇总文件中注明，原始文本可在各上游仓库核对。

开发构建工具（`vite`、`esbuild`、`rollup`、`@vitejs/plugin-vue`、`@types/estree`、`fdir`、`picomatch`、`tinyglobby`、`fsevents` 等，均为 MIT 许可）仅用于从 `client/` 源码构建门户，不随编译产物分发，版本见 `client/package-lock.json`。

## 二、Node.js 后端依赖

`package.json` 直接依赖：

| 组件 | 许可证 |
| --- | --- |
| express | MIT |
| cors | MIT |
| mongoose | MIT |

其传递依赖（版本见 `package-lock.json`，不随本仓库提交 `node_modules`）包括但不限于：`mongodb`、`bson`、`mongodb-connection-string-url`（Apache-2.0）；`kareem`（Apache-2.0）；`qs`（BSD-3-Clause）；`webidl-conversions`（BSD-2-Clause）；其余如 `body-parser`、`debug`、`mime-types`、`send`、`serve-static`、`iconv-lite`、`whatwg-url` 等为 MIT，`iconv-lite` 等少数为 MIT/ISC。完整清单与版本以 `package-lock.json` 为准。

运行 `npm install` 时会从 npm 源下载上述依赖；本项目不在仓库中再分发这些 Node 依赖的源码。

## 三、Python 运行时依赖

Python 依赖**不随仓库打包**，需要用户按 README / 初始化向导在本机安装。代码中可能导入的包及其常见许可证如下（以实际安装版本为准）：

| 组件 | 用途 | 许可证（参考） |
| --- | --- | --- |
| pypdf | PDF 文本解析 | BSD-3-Clause |
| pdfminer.six | PDF 版面（坐标/字号）解析 | MIT |
| python-docx | DOCX 解析 | MIT |
| requests | HTTP 请求 | Apache-2.0 |
| beautifulsoup4 | HTML 解析 | MIT |
| playwright | 页面渲染 | Apache-2.0 |
| openai | DeepSeek 兼容 API 客户端 | Apache-2.0 |
| pymongo | MongoDB 驱动 | Apache-2.0 |
| chromadb | 本地向量库 | Apache-2.0 |
| sentence-transformers | 本地向量模型 | Apache-2.0 |

说明：本项目源码与打包产物不再导入或要求 PyMuPDF（其常见授权为 AGPL-3.0 或商业授权）；PDF 文本使用 `pypdf`，PDF 版面使用 `pdfminer.six`（两者均为宽松许可）。Python 依赖不随仓库或插件包打包，由用户在本机安装，各包自带其许可证文本；`sentence-transformers` 默认模型 `all-MiniLM-L6-v2` 的模型权重也有其各自许可（模型卡通常标注 Apache-2.0，请以实际下载源为准）。

## 四、游戏 IP 素材声明

本项目早期内部版本的门户界面曾包含《全境封锁》（Tom Clancy's The Division）系列主题（包括 SHD / Rogue 徽标、主题选项与加载文案）。公开版本已移除该主题：门户只保留“经典蓝”，主题选择器、相关徽标图片和可见游戏文案均已删除，不再分发任何游戏素材；相关游戏名称与徽标的权利仍归其各自权利人所有，本项目与其不存在关联，也未获得其授权或背书。

## 五、运行时导入的开源题库内容

能力学院的「开源题库导入」功能**不随本仓库或插件包打包任何第三方题库内容**。生成任务运行时，程序会通过 GitHub API 校验候选仓库的许可证，只从许可证明确属于宽松许可（MIT / Apache-2.0 / BSD / ISC / CC-BY / CC0 / Unlicense / MPL-2.0）的仓库读取 README，并把少量题目整理后存入用户本机的 MongoDB；无许可证、许可证未知或为 AGPL 等不兼容许可的仓库一律跳过。导入的每道题都会在本地记录来源仓库、链接、星标数与许可证标识。

目前已接入的运行时开源题库：

| 仓库 | 用途 | 许可证 | 版权声明 |
| --- | --- | --- | --- |
| [lydiahallie/javascript-questions](https://github.com/lydiahallie/javascript-questions) | JavaScript 选择题（题干、选项、答案解析） | MIT | Copyright (c) 2019 Lydia Hallie |
| [sudheerj/reactjs-interview-questions](https://github.com/sudheerj/reactjs-interview-questions) | React 面试问答（整理为简答题） | MIT | Copyright (c) 2017-Present Sudheer Jonna |

上述内容按 MIT 许可证使用与再分发，完整许可文本与版权声明见 [THIRD_PARTY_LICENSES/runtime-question-banks.txt](THIRD_PARTY_LICENSES/runtime-question-banks.txt)。GitHub Roadmap、开源课程与其他检索到的公开网页仅作为元数据/参考链接或经改写后用于生成提示，不把其正文打包进本仓库；生成结果由用户本机模型输出并由用户自行核对使用范围。

本项目早期版本曾自动导入 `greatfrontend/top-javascript-interview-questions`、`greatfrontend/top-reactjs-interview-questions` 与 `febobo/web-interview` 的问答内容；上线前审计发现这些仓库在 GitHub 上未声明许可证，因此已移除对应的抓取与引用逻辑，并在本地数据库中清除了由这些来源导入的题目。若用户本地仍有其他来源的导入题，请按题目记录的来源仓库自行核对其许可证。

## 六、其他

- 本项目不是 DeepSeek 官方插件；“DeepSeek Harness（DSH）”名称仅用于说明兼容目标。
- 若你是第三方组件的权利人并认为本仓库的引用或声明有误，请通过 GitHub 仓库 issue 联系，我们会及时更正或移除相关内容。
- 本文件仅为便于合规审阅的汇总，不构成法律意见；完整、权威的许可文本以各组件官方发布为准。
