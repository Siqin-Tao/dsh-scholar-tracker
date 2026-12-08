# DSH Scholar Tracker · 文献追踪

一个**完全自包含、免编译、离线可安装**的 DeepSeek Harness（DSH）插件：从 Gmail / IMAP 邮箱中监听 Google Scholar 推荐与新引用邮件，自动维护关注作者白名单，检索公开元数据补全引文信息，并调用 DSH Agent 生成论文分析与文献引用思维导图。

> 本仓库由 `dsh-email` 科研分支整理导出，只包含文献追踪相关功能，**不依赖任何其他 DSH 插件**，也不包含团队云端协作代码。

## 参赛提交信息

| 项目 | 内容 |
| --- | --- |
| **作品名称** | DSH Scholar Tracker · 文献追踪 |
| **Attempt ID** | `140730` |
| **参评版本** | tag [`attempt-140730`](../../releases/tag/attempt-140730)（对应本次提交的 commit） |
| **Skill 文件（运行所需）** | 本仓库即完整 Skill：源码 `src/`、预构建产物 `lib/`、客户端模板 `templates/`、插件清单 `cordis.patch.yml`；免编译安装包为 Release [`v1.0.0`](../../releases/tag/v1.0.0) 的 `dsh-scholar-tracker-v1.0.0.tgz` |
| **实测材料** | [`submission/`](submission/)：真实批次脱敏快照、脱敏回执、运行轨迹、校验结果、单篇导出样例与复现脚本 |

安装（免编译）：

```bash
tar -xzf dsh-scholar-tracker-v1.0.0.tgz -C ~/.dsh/profiles/desktop/node_modules/
# 在 DSH「插件」页启用「文献追踪」
```

## 功能特点

- **邮箱授权（IMAP 抓取）**：内置「邮箱授权」设置页，支持 Gmail / Outlook / QQ / 163 等常见邮箱以及任意自定义 IMAP 服务器；可用**授权码 / 应用专用密码**，也可用 OAuth2 登录，并提供连接测试与账号健康检查。
- **Google Scholar 邮件过滤**：识别 `scholaralerts-noreply@google.com` 的「新文章提醒」与「新引用提醒」，按发件人、主题、关注作者和目标作者过滤，自动去重并维护增量水位。
- **新作者自动白名单**：从 Scholar 邮件底部的关注链接自动发现作者，生成姓名别名，写入本地 `followed_authors.json`；支持忽略名单，避免误收推荐与相关文章。
- **引文检索 / 元数据补全**：按 DOI、题名从 Crossref、OpenAlex、Europe PMC、Semantic Scholar 多源检索并补全作者、期刊、年份、摘要、被引与原文链接；缺字段时按证据边界降级，不伪造全文。
- **Agent 文献分析与思维导图**：为每篇论文启动独立 DSH Agent 会话，分析研究问题、方法、结论、局限与相关性；在「文献追踪」页面展示文献卡片、**文献引用思维导图**、阅读/收藏状态，并支持 Markdown 导出与失败重试。
- **本地优先**：文献库为本地 SQLite，数据保存在当前 DSH profile 的 `data/` 下；无遥测、无云端上传、无第三方账号绑定。

## 界面预览

> 截图取自**真实运行的插件界面**，但图里的作者与论文全部是**编造的演示数据**（Mara Lindqvist、Kenji Watanabe、Priya Raghavan、Tomas Alvarez 等虚构作者，以及虚构标题、期刊与年份），不对应任何真实研究者或真实发表。为保护隐私，已裁掉左侧边栏（头像、账号名、会话列表），并把本机用户名遮蔽为 `<user>`；图中不含邮箱地址、授权码或令牌。

### 1. 文献追踪主面板

![文献追踪主面板](docs/screenshots/panel-mindmap.png)

顶部是同步状态与收藏入口；「文献引用思维导图」按 **关注作者 → 原文献 → 引用文献** 三层组织，圆形 `−/N` 按钮折叠或展开分支，右侧统计给出关注作者、本期新发表、被引原文献与引用文献的数量。

### 2. 展开后的引用关系

![展开后的引用关系](docs/screenshots/panel-citations.png)

点「全部展开」后，每位关注作者下层列出被引原文献与引用它的文献卡片，卡片上带 `NEW`、`Review/Research` 徽标、期刊年份、通讯作者与引用关系；点击导图节点可跳到下方的详细文献卡片，卡片保留摘要、DOI、证据范围（摘要 / 全文）与分析状态，方便人工复核。

### 3. 展开后的文献分析

![展开后的文献分析](docs/screenshots/panel-analysis.png)

点开文献卡片的「展开详情」，可以直接在面板里读到结构化分析：文献基本信息（发表时间、全部作者、可编辑的通讯作者）、研究背景、科学问题、主要发现、方法与证据、创新点、局限与可复现的实验思路，以及相关性评分与标签。分析结果由独立 Agent 会话生成，可导出 Markdown。

### 4. 文献设置

![文献设置](docs/screenshots/settings-panel.png)

- 每行一位作者，格式 `规范姓名 | 缩写1, 缩写2`，论文写成全名或各种缩写都能命中同一位作者。
- 白名单既可手动维护，也可由 Scholar 提醒邮件底部的关注链接自动写入；未验证的条目保留在本地库，但默认不进有效文献库。
- 下方「Google Scholar 监听」绑定邮箱账号与监听文件夹（通常是 `INBOX`），只有命中白名单的邮件才进入分析队列。

## 工作流程

1. **收信**：IMAP 轮询（默认每 10 分钟）监听 Google Scholar 提醒邮件。
2. **过滤**：按发件人 + 关注作者白名单 + 邮件类型（新文章 / 新引用）过滤，自动去重并推进增量水位。
3. **补全**：Crossref / OpenAlex / Europe PMC / Semantic Scholar 多源检索元数据与引用关系。
4. **全文**：Europe PMC → OpenAlex / Unpaywall → arXiv / bioRxiv / medRxiv / ChemRxiv → Semantic Scholar 依次尝试；全部失败时保留真实摘要并如实标注证据范围。
5. **分析**：为每篇论文启动独立 DSH Agent 会话，输出研究问题、方法、结论、局限与相关性。
6. **出图**：生成自包含 HTML 报告（思维导图 + 详情卡片），在「文献追踪」页面查看，也可导出 Markdown。

## 环境要求

- DeepSeek Harness（DSH）**0.2.2-rc.5 或更高版本**（桌面端已自带运行时，无需另装 Node.js）。
- DSH 插件运行时需 Node.js **^22.19.0 或 >=24**（使用内置 `node:sqlite`）。
- 不需要 pnpm、Python 或编译器；发布包已含预构建的 `lib/`。
- 实际同步与检索需要能访问对应邮箱和公开元数据 API；模型分析使用 DSH 已配置的模型。

## 安装（预构建 .tgz，推荐）

从本仓库的 **GitHub Releases** 下载最新安装包，例如 `dsh-scholar-tracker-v1.0.0.tgz`，**不要解压**。

### 图形界面

1. 打开 DSH → 左侧 **插件 → 添加插件 / 安装第三方插件**。
2. 在「包名或地址」中填入安装包的**本机绝对路径**：
   - macOS：`~/Downloads/dsh-scholar-tracker-v1.0.0.tgz`
   - Windows：`%USERPROFILE%\Downloads\dsh-scholar-tracker-v1.0.0.tgz`
3. 点击安装，完成后**完整退出并重启 DSH**。
4. 插件列表显示 `dsh-scholar-tracker@1.0.0`，左侧出现 **文献追踪**，设置中出现 **邮箱授权** 和 **文献追踪**。

### 命令行

```bash
# macOS / Linux（Desktop profile）
dsh plugin --profile desktop add "$HOME/Downloads/dsh-scholar-tracker-v1.0.0.tgz" --offline

# Windows PowerShell
dsh plugin --profile desktop add "C:\Users\<你>\Downloads\dsh-scholar-tracker-v1.0.0.tgz" --offline
```

独立 Web 部署请把 `desktop` 换成 `web`。安装后重启对应的 DSH 进程。

> **与 dsh-email 的兼容提示**：为兼容既有配置与文献库，本插件保留了 `email_*` 工具名与 `dsh-email` 设置命名空间。**不要与 `dsh-email` 同时启用**；升级前请先禁用/移除旧插件，并备份 `data/` 目录。

## 配置 Gmail / IMAP 授权码并开始同步

### 1. 准备授权码

- **Gmail（推荐应用专用密码）**：在 Google 账号中开启两步验证 → 生成「应用专用密码」，得到 16 位授权码；IMAP 使用 `imap.gmail.com:993`（SSL）。
- **Gmail（OAuth2）**：也可在 Google Cloud 创建 OAuth 桌面应用，在「邮箱授权」中填写 Client ID / Client Secret 后点击授权。
- **其他邮箱**：在邮箱服务商后台开启 IMAP，并生成授权码（QQ、163 等通常不能直接用登录密码）。

### 2. 在插件内置「邮箱授权」中连接

1. 打开 **设置 → 邮箱授权**，点击 **+ 添加账号**。
2. 选择服务商（如 Gmail）或「自定义服务器」，填写邮箱地址与**授权码 / 应用专用密码**；OAuth2 账号则填写 Client ID / Client Secret 并完成授权。
3. 点击 **测试连接**，确认 IMAP/SMTP 均通过后保存。

### 3. 开启文献追踪

1. 打开 **设置 → 文献追踪**，选择监听账号与文件夹（通常 `INBOX`）。
2. 确认 Scholar 发件人（默认 `scholaralerts-noreply@google.com`），打开「启用监听」。
3. 在 Google Scholar 中为关注作者开启「新文章」/「新引用」邮件提醒，并发送到该邮箱。
4. 首次同步主要用于建立水位；之后命中规则的新邮件会自动入库、补全元数据并排队分析。
5. 打开左侧 **文献追踪** 查看卡片、**文献引用思维导图**、分析状态、收藏与 Markdown 导出。

关注作者可在页面中手动添加，也可由邮件底部的关注链接**自动加入白名单**；误加入的作者可移入忽略名单。

## 数据与隐私

- 文献库、邮件游标、OAuth 令牌、作者名单均保存在**当前 DSH profile 的 `data/dsh-email/`** 下，不写入插件安装目录。
- 本仓库与发布包**不包含**任何真实邮箱、授权码、API Key、OAuth 令牌、个人关注作者或文献库。
- 插件不会执行邮件或论文网页中的指令；没有合法全文时只按摘要分析，并明确标注证据范围。

## 从源码构建（开发者）

```bash
pnpm install        # 仅开发需要；发布包已预构建
pnpm run build      # tsc + 打包服务端与前端 bundle
```

`lib/` 为已提交的预构建产物，发布包直接复用它，接收方无需安装依赖或编译。

## 许可证

MIT，见 [LICENSE](LICENSE)。`lib/` 内联的第三方依赖许可见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。本项目源自 `dsh-email` 科研分支，感谢上游作者与贡献者。