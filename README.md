<div align="center">

# No Workspace for DSH

**让会话保持独立，而不是被迫塞进一个文件夹。**

[English](README.en.md) · 简体中文

[![npm](https://img.shields.io/npm/v/dsh-plugin-no-workspace?style=flat-square&color=cb3837)](https://www.npmjs.com/package/dsh-plugin-no-workspace)
[![CI](https://github.com/SpookySandwich/dsh-plugin-no-workspace/actions/workflows/ci.yml/badge.svg)](https://github.com/SpookySandwich/dsh-plugin-no-workspace/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/SpookySandwich/dsh-plugin-no-workspace?style=flat-square)](https://github.com/SpookySandwich/dsh-plugin-no-workspace/releases/latest)
[![DSH](https://img.shields.io/badge/DSH-0.2.3--alpha.3-23272f?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![License](https://img.shields.io/badge/license-MIT-f0b429?style=flat-square)](LICENSE)

为 DeepSeek Harness 添加真正的一等「无工作区」会话，同时保留原生工作区体验。

![No Workspace 演示](assets/no-workspace-demo.gif)

*从工作区中选择「无工作区」；即使随后收起工作区，独立会话仍直接显示在侧边栏。*

</div>

## 它解决什么

DSH 原本会把每个会话放进工作区，或显示在一个额外的「未分组」文件夹中。这个插件把“未绑定工作区”变成真正的一等状态：独立会话直接出现在侧边栏，不显示虚构的「未分组」目录，也不会偷偷继承当前工作区。

| 场景 | 安装后 |
| --- | --- |
| 点击顶部「新建会话」 | 创建独立会话，不继承当前或最近使用的工作区 |
| 在工作区选择器中选择「无工作区」 | 将当前会话无损移出工作区 |
| 收起真实工作区 | 独立会话仍作为一级会话显示 |
| 打开独立空白会话 | 输入、模型选择、附件与发送立即可用 |
| 使用原生工作区功能 | 搜索、菜单、拖放、排序、归档和目录选择保持不变 |

## 安装

```bash
dsh plugin --profile desktop add dsh-plugin-no-workspace
```

从本地源码或打包文件安装：

```bash
dsh plugin --profile desktop add ./dsh-plugin-no-workspace
# 或
dsh plugin --profile desktop add ./dsh-plugin-no-workspace-1.5.5.tgz
```

安装或升级后重启 DSH，使宿主端和客户端代码同时重新加载。

## 设计原则

- **不替换原生侧边栏**：插件适配共享的新建动作，保留原生组件及快捷键分发。
- **不伪造文件夹**：只隐藏独立会话外层的「未分组」容器，并以与原生样式一致的「无工作区」/ “No Workspace” 标题和留白与上方工作区分开；会话行保留原生状态栏位，使空白、已有内容和运行中的会话标题对齐。
- **不损坏历史**：解绑只更新工作区会话索引，完整保留会话事件、草稿与上下文。
- **不污染执行目录**：新独立会话使用用户主目录作为中性的执行目录。
- **不破坏语言体验**：界面随 DSH 显示「无工作区」或 “No Workspace”。

## 工作方式

宿主端提供创建独立会话和无损解绑的轻量路由；客户端只改变三处行为：通用新建会话、独立会话的 composer 门禁，以及原生工作区选择器。图标、箭头、菜单定位和会话行继续沿用 DSH 的原生布局与交互。

## 验证

```bash
npm ci
npm test
npm run check:package
```

自动测试覆盖宿主行为、DSH 0.2 导航契约及持久化。`npm run test:e2e` 会自行创建并清理临时 Web profile 和无头浏览器，验证真实会话创建、预设创建器（Agent Preset Creator）与草稿初始化选项、原生 Web 快捷键、显式工作区选择、草稿转移、解绑以及侧边栏独立会话区块的中英标题、原生标题样式与会话标题对齐。若官方 DSH `0.2.3-alpha.3`（或 `0.2.3-alpha.2` / `0.2.3-alpha.1` / `0.2.2-rc.5` / `0.2.2-rc.4` / `0.2.2-rc.3` / `0.2.2-rc.1` / `0.2.1-rc.5` / `0.2.1-rc.2` / `0.2.0-rc.2`）不在当前项目依赖中，请通过 `DSH_QA_MODULES` 指定其 node_modules；也可通过 `DSH_QA_BROWSER` 指定 Chromium/Edge 路径。Windows CI 在 Node `24.22.3` 上测试 `0.2.3-alpha.3` 与 `0.2.3-alpha.2`。工作区路径检查按真实路径比较，因此临时目录为 Windows 8.3 短路径时（如 CI 运行器）同样可以通过。`0.2.3-alpha.1` 仍因该版本的 Cordis 依赖包问题暂不纳入 CI。测试结果保存在 `scratch/e2e-current/`，不会使用日常 DSH profile。

## 兼容性

未发布（当前源码）将官方 DSH `0.2.3-alpha.3` 纳入 `peerDependencies` 和 `engines.dsh` 的兼容范围，支持 npm 严格依赖安装，并保留此前支持的所有宿主版本。该宿主与 alpha.2 相同，要求 Node `^24.22.3 || >=26.13.1`。alpha.3 新增侧栏对话（`/side`）：独立会话的复用现仅限没有 `origin` 的普通会话，空白的侧栏对话不会被当作独立会话复用或在主视图中打开，侧栏对话的输入框与工作区选择器保持原生。Windows CI 在 Node `24.22.3` 上同时对 alpha.3 与 alpha.2 运行插件打包文件的浏览器验收测试。验收脚本改为按真实路径比较工作区目录，修复 CI 运行器临时目录为 Windows 8.3 短路径时 alpha 任务失败的问题。

版本 `1.5.6`：将官方 DSH `0.2.3-alpha.2` 纳入 `peerDependencies` 和 `engines.dsh` 的兼容范围，支持 npm 严格依赖安装。该宿主要求 Node `^24.22.3 || >=26.13.1`。Windows CI 在 Node `24.22.3` 上安装插件打包文件并运行 alpha.2 浏览器验收测试。现有插件代码无需改动即可通过验收。

版本 `1.5.5`：在声明的兼容范围中显式纳入官方 DSH `0.2.3-alpha.1`，解决 npm 默认预发布语义下的 `ERESOLVE` 依赖解析限制，并保留此前支持的所有宿主版本（`0.2.3-alpha.1` 需要 Node `>=24.9.0`；在官方重新发布其 Cordis 依赖包前，Windows CI 矩阵暂跳过该 alpha 版本）。提升侧边栏独立会话区块的选择器优先级（`[data-dsh-nw-ungrouped][data-dsh-nw-heading]:not(:first-child)`），确保在 `0.2.3-alpha.1` 新的客户端样式挂载顺序下仍保持与上方工作区的 `12px` 间距。修复切换界面语言后工作区选择器中「无工作区」/ “No Workspace” 合成项缓存未随语言刷新标题的问题。仅在主对话视图（`main.conversation` 槽位）中注入「无工作区」选项、标识与选择跟踪，且仅在非内嵌场景（`occurrence !== 'embedded'`）下解锁独立空白会话输入框，使代码审阅（Code review）与右侧栏对话等内嵌会话保持原生工作区选择器与门禁行为。

版本 `1.5.3` – `1.5.4`：在声明的兼容范围中显式纳入官方 DSH `0.2.2-rc.4` 与 `0.2.2-rc.5`，解决 npm 默认预发布语义下的 `ERESOLVE` 依赖解析限制，并保留此前支持的所有宿主版本。浏览器验收与 Windows CI 矩阵纳入 rc.4 与 rc.5；这两个宿主均需要 Node `>=24.9.0`。rc.5 仅调整网页搜索提供方的选择（DeepSeek 模型改用服务端搜索），插件不涉及网页搜索，无需代码改动。在 rc.4 上使用本地模拟提供方验证了输出前及部分输出后的 `CONTENT_REFUSED`：独立会话仍可选择，在宿主重启后仍能恢复并继续发送提示词。

版本 `1.5.2`：在声明的兼容范围中显式纳入官方 DSH `0.2.2-rc.3`（同时保留 `0.2.2-rc.1`、`0.2.1-rc.5`、`0.2.1-rc.2` 与 `0.2.0-rc.2` 支持），解决 npm 默认预发布语义下的 `ERESOLVE` 依赖解析限制，并覆盖侧边栏新建/导入操作行及工作区选择与导入流程兼容验证。

版本 `1.5.1`：将侧边栏「无工作区」/ “No Workspace” 标题调整为与 DSH 原生「工作区」/ “Workspaces” 分组标题一致的字号、字重与水平内边距，并以区块留白替代顶部细分隔线；保留独立会话行的原生状态栏位，使空白、已有内容和运行中的会话标题与工作区内的会话标题对齐（修复 [#6](https://github.com/SpookySandwich/dsh-plugin-no-workspace/issues/6)）。

版本 `1.5.0`：在声明的兼容范围中显式纳入官方 DSH `0.2.2-rc.1`（同时保留 `0.2.1-rc.5`、`0.2.1-rc.2` 与 `0.2.0-rc.2` 支持），解决 npm 默认预发布语义下的 `ERESOLVE` 依赖解析限制。官方 DSH `0.2.2-rc.1` 声明需要 Node `>=24.9.0`，插件在旧版宿主上继续保持 Node 22 兼容（不引入破坏旧运行环境的全局 Node 版本下限）。改用原生工作区选择器状态（`anchorRef` 与 `selectedId`）识别独立会话 composer 标识，取代原先仅匹配英中文占位文本的做法，使多语言（含日文、法文、德文、俄文、西文、葡文等）宿主环境均能准确呈现独立标识与原生 aria 属性（中文显示「无工作区」，其他语言沿用既有英文兜底，不引入多语言词库功能扩展），并避免将名称恰好为「No Workspace」、「Choose workspace」或「研究資料」的真实工作区误判为独立会话；在解绑或插件卸载时完整恢复原生文本与属性。

版本 `1.4.0`：在声明的兼容范围中显式纳入官方 DSH `0.2.1-rc.5`（同时保留 `0.2.1-rc.2` 与 `0.2.0-rc.2` 支持），解决 npm 默认预发布语义下的 `ERESOLVE` 依赖解析限制。完整适配 `DraftInitializationOptions.whenDraftExists`（`keep` / `append` / `replace`）策略，支持无提示词替换及显式策略优先级，并纳入并发请求去重。Settings 中的 Agent Preset Creator 独立导航仅复用当前选中的同预设或预设未知的独立空白会话，严格保护其他模式草稿（如默认空白草稿）不被篡改预设；与原生在所有工作区空白会话中搜索复用不同，插件仅作用于当前选中的独立空白会话，避免跳至背景中的独立空白会话。普通无参数「新建会话」继续创建全新的默认预设独立空白会话（在 rc.5 上原生工作区导航改为复用工作区既有空白会话，但插件对独立会话刻意保持全新创建策略，防止意外继承历史状态或残留草稿）。

版本 `1.3.1`：在隐藏原生「未分组 / Ungrouped」项目行后，为侧边栏独立会话区块补充顶部细分隔线与随界面语言切换的「无工作区」/ “No Workspace” 标题（修复 [#5](https://github.com/SpookySandwich/dsh-plugin-no-workspace/issues/5)，避免独立会话在视觉上紧贴并看似归属于上方最后一个工作区）。同时改用原生稳定行键 `data-row-key="workspace:"` 识别独立会话区块，避免将名称恰好为 `Ungrouped` 或「未分组」的真实工作区误判为未分组容器，并在插件卸载或节点复用时清理标记属性。

版本 `1.3.0`：在声明的兼容范围中纳入官方 dsh `0.2.1-rc.2`（同时保留 `0.2.0-rc.2` 支持）。适配 `uiWorkspace.startSession` 新增的 `agentPreset`、`prompt` 和 `clearPreviousDraft` 选项，使未指定工作区的预设创建（如设置中的 Agent Preset Creator）和草稿初始化保持为独立会话而不继承工作区；预设创建仅复用当前选中的合格独立空白会话（通过宿主 `/create` 传入 `sessionId`、`agentPreset` 与 `cwd` 并遵循返回的会话 ID），合并相同的并发选项请求，并通过 `conversation.input.requestDraftInitialization` 处理草稿初始化及中文/英文拦截提示。普通无参数「新建会话」现在始终创建全新的默认预设独立空白会话（与 DSH `0.2.1-rc.2` 原生策略一致，避免误复用残留的 Creator 空白会话；在 `0.2.0-rc.2` 上连续点击普通「新建会话」也会新建独立空白会话而不再复用旧空白会话；此外，仅传草稿选项而未传 `agentPreset` 的程序化全局调用会直接复用当前合格独立空白会话并保留其既有预设）。

版本 `1.2.1`：统一适配 `uiWorkspace.startSession`，覆盖侧边栏、标题栏和原生快捷键入口；通过主视图保留信息定位当前会话，并在插件卸载时恢复原生导航。

版本 `1.2.0`：将声明的宿主兼容目标更新为官方 dsh `0.2.0-rc.2`。独立会话仍通过原生 Session Controller 创建，移出工作区仍调用 `workspace.detachSession`。

版本 `1.1.0`：通过原生 Session Controller 创建可持久恢复的独立会话；适配侧边栏组件属性与拆分后的工作区入口，避免修改已缓存的注入结果。

声明兼容范围为 `>=0.2.0-rc.2 <0.3.0-0 || 0.2.1-rc.2 || 0.2.1-rc.5 || 0.2.2-rc.1 || 0.2.2-rc.3 || 0.2.2-rc.4 || 0.2.2-rc.5 || 0.2.3-alpha.1 || 0.2.3-alpha.2 || 0.2.3-alpha.3`。官方 DSH `0.2.0-rc.2`、`0.2.1-rc.2`、`0.2.1-rc.5`、`0.2.2-rc.1`、`0.2.2-rc.3`、`0.2.2-rc.4`、`0.2.2-rc.5`、`0.2.3-alpha.1`、`0.2.3-alpha.2` 与 `0.2.3-alpha.3` 满足该范围。旧版 DSH 请保留上一插件版本。[验证记录](.github/reviews/dsh-0.2.2-rc.1.md)。

已发布版本可从 [npm](https://www.npmjs.com/package/dsh-plugin-no-workspace) 安装。测试当前源码时，先运行 `npm ci` 和 `npm pack`，再运行 `dsh plugin --profile desktop add ./dsh-plugin-no-workspace-1.5.5.tgz`。发布完整性检查见 [发布流程](.github/RELEASING.md)。

当前源码兼容目标为 DSH `0.2.3-alpha.3`（同时兼容 `0.2.3-alpha.2`、`0.2.3-alpha.1`、`0.2.2-rc.5`、`0.2.2-rc.4`、`0.2.2-rc.3`、`0.2.2-rc.1`、`0.2.1-rc.5`、`0.2.1-rc.2` 与 `0.2.0-rc.2`）。运行 `npm ci`、`npm test` 和 `npm run check:package` 可验证构建及发布包。更新后请重启 DSH。


`1.1.0` 曾在 DSH `0.1.5-rc.2` 的隔离 Web 环境验证空会话持久化和移出工作区。客户端加载有自动化测试。

## License

[MIT](LICENSE) © SpookySandwich
