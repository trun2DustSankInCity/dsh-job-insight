# 第三方组件与许可声明

本项目（dsh-job-insight）自身代码采用仓库根目录 [LICENSE](LICENSE) 中的授权（PolyForm Noncommercial 1.0.0 + Anthropic/Claude 附加限制）。

以下第三方组件由本项目使用、引用或以编译产物形式分发，其版权与许可归各自作者所有。项目自身的许可条款不改变这些组件原有的许可义务。

## 一、前端编译产物

`service/portal-dist/assets/` 下的编译产物包含以下开源库（打包压缩后名称可能不可见；版本以构建时锁定为准，源码中不包含这些库的源码仓库）：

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
| normalize-wheel-es | 滚动处理 | MIT |
| async-validator | 表单校验 | MIT |
| @ctrl/tinycolor | 颜色处理 | MIT |
| @floating-ui / @popperjs | 定位计算 | MIT |

以及这些组件各自依赖的其他小型工具库（通常为 MIT / ISC / BSD）。相应许可证全文可在各组件官方仓库中查看。构建产物中保留了部分库的 `@license` 注释。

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
| PyMuPDF（fitz） | PDF 解析（备用） | AGPL-3.0 或商业授权 |
| python-docx | DOCX 解析 | MIT |
| requests | HTTP 请求 | Apache-2.0 |
| beautifulsoup4 | HTML 解析 | MIT |
| playwright | 页面渲染 | Apache-2.0 |
| openai | DeepSeek 兼容 API 客户端 | Apache-2.0 |
| pymongo | MongoDB 驱动 | Apache-2.0 |
| chromadb | 本地向量库 | Apache-2.0 |
| sentence-transformers | 本地向量模型 | Apache-2.0 |

注意：**PyMuPDF 通常按 AGPL-3.0 授权**（也可向其作者购买商业许可）。如果你将本项目与 PyMuPDF 一起分发或提供网络服务，需要自行评估 AGPL-3.0 的合规义务；本项目不代为授权。`sentence-transformers` 默认模型 `all-MiniLM-L6-v2` 的模型权重也有其各自的许可（模型卡通常标注 Apache-2.0，请以实际下载源为准）。

## 四、游戏 IP 素材声明

本项目早期内部版本的门户界面曾包含《全境封锁》（Tom Clancy's The Division）系列主题（包括 SHD / Rogue 徽标、主题选项与加载文案）。公开版本已移除该主题：门户只保留“经典蓝”，主题选择器、相关徽标图片和可见游戏文案均已删除，不再分发任何游戏素材；相关游戏名称与徽标的权利仍归其各自权利人所有，本项目与其不存在关联，也未获得其授权或背书。

## 五、其他

- 本项目不是 DeepSeek 官方插件；“DeepSeek Harness（DSH）”名称仅用于说明兼容目标。
- 若你是第三方组件的权利人并认为本仓库的引用或声明有误，请通过 GitHub 仓库 issue 联系，我们会及时更正或移除相关内容。
- 本文件仅为便于合规审阅的汇总，不构成法律意见；完整、权威的许可文本以各组件官方发布为准。
