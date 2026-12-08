# 课题组文献协作工作台：一次性安装包（含完整邮件能力）

赛题：[科研协作插件：改进课题组的科研协作流程](https://play.bohrium.com/challenge/challenge-8dcf809c)

本提交把课题组文献协作插件与它运行所需的完整邮件插件一起打包。解压后安装包内两个插件即可使用，不需要再从插件市场安装任何其他插件，也不需要 node_modules、现场编译或 Python 运行时。

> 重要：插件源代码未做任何修改。包内只是发行整理：去掉本机运行数据、Supabase 本地配置，并把 dsh-email 自带的关注作者名单换成该插件发行设计中的空模板。代码文件哈希见 docs/validation/plugin-integrity.json。

## 0. 一句话说明

- 个人侧：从已授权的邮箱抓取 Google Scholar 新文章/新引用提醒，过滤、补全公开元数据、调用本机 DSH Agent 生成中文分析，形成可检索文献库。
- 团队侧：把结构化文献推送到课题组共享池，生成主题星图，成员可认领组会快闪、写核对批注、导出脱敏协作包。
- 邮件侧：完整的多账号邮件工作台（IMAP/POP3/SMTP、Gmail/Outlook OAuth2、AgentMail、搜索、附件、草稿、审批发信、通讯录等），既是独立功能，也是协作插件读取 Scholar 邮件的底座。

## 1. 真实科研问题与协作环节

课题组每周要从大量 Scholar 提醒中筛出值得在组会讨论的论文。原来的流程是：

1. 一位同学逐封打开提醒，复制标题/链接，查 DOI、作者、摘要；
2. 把论文发给另一位同学，由后者判断是否认领组会快闪；
3. 两个人再对着消息记录确认谁认领、谁写过什么意见；
4. 讨论结束后，结论散落在聊天记录和本地笔记里，下一位成员接不上。

真正的断点不是“缺少一个论文列表”，而是筛选理由、证据范围和认领/批注状态无法在成员之间交接。本插件把这条链路做成可回源的共享对象：

- 负责追踪的成员把论文与 AI 摘要推送到团队池，附一句推荐说明；
- 另一位成员直接在共享卡片上认领快闪、写批注；
- 双方看到的是同一份 Supabase 记录，而不是截图和聊天记录；
- 导出时只带结构化题录、摘要与批注，不带个人邮箱和原始邮件。

## 2. 包内文件

~~~text
plugin/
  dsh-email-1.0.1-scholar.4.tgz        # 完整邮件 + Scholar 文献追踪插件（自包含）
  dsh-email/                            # 同版解包目录，供“本地目录”安装
  dsh-lab-scholar-collab-0.1.1.tgz      # 课题组协作工作台
  dsh-lab-scholar-collab/               # 同版解包目录
  SHA256SUMS
  INSTALL.md                            # 最短安装步骤
samples/
  scholar-paper-import.md               # 单篇公开论文的导入/分析/导出样例
  sandbox/                              # 插件自带虚构沙盒 fixture
  README.md
collaboration/
  README.md                             # 协作交接协议与真实状态说明
  sandbox-collaboration-demo.json       # 虚构演示：共享池/认领/批注
  handoff-checklist.md
  handoff-config.example.json           # 占位符，无真实密钥
real-use/
  scholar-pipeline.sanitized.json       # 作者本人真实批次的脱敏投影
  monthly-summary.sanitized.md          # 同批次可读月报
  README.md
  sanitization-receipt.json             # 脱敏口径与源文件哈希（源文件不入包）
results/
  verification-summary.json             # 本次离线核验结果
  actual-use-overview.svg               # 真实批次统计图（不是论文复现图）
  run.log
src/
  prepare_evidence.py                   # 从本机真实数据生成脱敏投影
  verify_delivery.py                    # 离线交付核验
  run_verification.py                   # 跑核验、写日志/轨迹、回填 ARM 校验和
docs/validation/
  plugin-integrity.json                 # 包内代码文件 SHA-256
  README.md
arm_manifest.json
characterization.json
trace/trace.jsonl
~~~

## 3. 实测运行环境

| 项目 | 实测值 |
| --- | --- |
| 操作系统 | macOS 26.4 (arm64)，构建与验证机器 |
| DSH | DeepSeek Harness Desktop 0.2.2-rc.5 |
| Node.js | v24.16.0 |
| 插件运行 | 两个插件同时启用；本会话中 email_*、scholar_paper、lab_collab_workspace 工具已注册 |
| 离线核验 | Python 3.9.6，仅标准库 |
| 网络 | 真实 Scholar 同步需要可访问邮箱服务器；本次成功批次为 2026-12-03，之后本机 DNS/网络失败已如实记录 |
| 模型 | 使用本机 DSH 已配置模型；分析会产生模型用量 |

Windows 10/11 也可用；dsh-email 的 Windows 安装说明在包内 plugin/dsh-email/INSTALL_WINDOWS.md。

## 4. 安装（一次解压，两步安装，无需其他插件）

先解压整个 ZIP，不要直接在压缩包里点安装。然后：

### 第一步：安装邮件底座 dsh-email

1. 打开 DSH 左侧“插件”页；
2. 点“添加插件” → “本地目录”；
3. 选择 plugin/dsh-email/ 目录；
4. 确认插件启用；如提示重载，按提示重载。

如果当前 DSH 版本只接受安装包，也可选择 plugin/dsh-email-1.0.1-scholar.4.tgz。

### 第二步：安装课题组协作工作台

1. 同样的“添加插件” → “本地目录”；
2. 选择 plugin/dsh-lab-scholar-collab/ 目录；
3. 启用“课题组文献协作工作台”；
4. 重载 DSH 页面，左侧应出现“课题组文献协作”入口。

顺序不能反：协作插件在运行时通过公开 API 调用 dsh-email 的配置解析与 EmailService；先装邮件底座，协作插件才能读取已授权账号。

不要同时启用插件市场里的原版 dsh-email 与本包内的 scholar 分支，否则 tool-email、Client id 和路由会冲突。本包内已经包含邮件能力，不需要额外安装。

安装后不需要执行 npm install、不需要 node_modules、不需要编译；两个 lib/ 目录已包含构建产物。

## 5. 配置邮箱与 Scholar 追踪

1. DSH → 设置 → 邮箱授权：添加自己的账号。Gmail 按页面提示配置 OAuth；其他邮箱用 IMAP 授权码（不是网页登录密码）；也支持 AgentMail 与 POP3。
2. 打开“文献追踪”面板 → 文献设置：选择监听账号与文件夹、Scholar 发件人范围、研究方向、分析 Prompt、模型和报告目录。
3. 首次自动扫描只建立水位，不批量分析历史邮件；之后只处理新到且发件人匹配的邮件。
4. 如需补录指定历史邮件，使用 scholar_paper(action=backfill) 并明确给出 UID（单次最多 20 封）。
5. 回到协作插件 → 配置与白名单 → “DSH 邮箱授权与同步频率”，选择账号、设置同步频率（10/15/30/60 分钟），保存。
6. 先点“测试 Scholar 邮箱（最多 3 封）”做只读验证；再点“立即同步 Scholar 邮件”。

团队空间需要课题组自己的 Supabase（可选）：在 Supabase SQL Editor 执行 plugin/dsh-lab-scholar-collab/supabase/schema.sql，然后填写 Project URL、Anon Key、Lab Space ID。没有 Supabase 也可以先用默认沙盒模式体验全部交互。

## 6. 完整邮件能力清单

本包内的 dsh-email 1.0.1-scholar.4 覆盖：

- 多账号：IMAP、POP3、SMTP；Gmail/Outlook OAuth2；AgentMail；腾讯企业邮预设；零凭据域名自动识别；代理。
- 收件与检索：文件夹树、分页列表、按发件人/收件人/主题搜索、日期筛选、未读筛选、全文读取、附件下载。
- 写信与安全：草稿、富文本/纯文本、附件、cid 内联图、定时发送、发信审批闸门、收件人禁止规则。
- 本机能力：SQLite 任务恢复、联系人/拼音索引、退信与删除、主题工作台。
- Scholar 流水线：新邮件监听、主题硬过滤、作者白/黑名单与自动发现、DOI/题名去重、Crossref/OpenAlex/PubMed/Europe PMC/Semantic Scholar/arXiv/bioRxiv/medRxiv/ChemRxiv 元数据核对。
- 证据边界：Europe PMC 开放 XML → OpenAlex/Unpaywall → 预印本 → Semantic Scholar → 明确全文页的五级全文瀑布流；拿不到全文时明确标为“仅摘要/仅邮件片段/仅标题”，不冒充全文结论。
- 本机 PDF：卡片上传或拖拽 PDF，流式上传到本机 Host，25 MiB 上限，正文只进本机分析会话。
- Agent：每篇论文一个独立 DSH Session，工具被单调拒绝，邮件/网页内容按不可信数据处理；支持重试、失败保留、中文/英文分析语言。
- 工具：email_list、email_read、email_search、email_watch、email_folders、email_health、email_attachment、scholar_paper、lab_collab_workspace。

## 7. 课题组协作与交接

### 角色 A：追踪与推送

1. 个人空间同步 Scholar 邮件；
2. 在卡片上查看证据范围与分析；
3. 点“推送到团队空间”，可附推荐说明；
4. 团队星图按主题聚类；可点“Agent 重新聚类星图”。

### 角色 B：认领与批注

1. 打开团队空间，按主题/关键词/成员筛选；
2. 点“认领快闪”（原子条件更新，后来者不会覆盖先认领者）；
3. 在卡片底部写核对批注；
4. 点“导出脱敏协作包 (.json)”交给下一位成员或存档。

### 交接材料

- 共享池：Supabase 中同一 lab_space_id 的记录；
- 认领：claimed_by_member_id 条件更新；
- 批注：paper_annotations 表；
- 脱敏包：只含题录、分析摘要、关键词、认领与批注，不含邮箱、原始邮件、令牌、本地路径。

详细交接步骤见 collaboration/README.md 与 collaboration/handoff-checklist.md。

## 8. 样例复测

### A. 无邮箱、无模型、无 Supabase 的离线核验（推荐先跑）

~~~bash
cd challenge-8dcf809c
python3 src/run_verification.py
~~~

它会真实执行 src/verify_delivery.py，重新生成 results/verification-summary.json、results/actual-use-overview.svg、results/run.log 和 trace/trace.jsonl。最后一行应为 PASS: all ... delivery checks passed。

### B. 沙盒协作演示（不需要任何账号）

1. 安装并启用两个插件；
2. 打开“课题组文献协作”，默认就是沙盒模式；
3. 在成员 A/B/C 间切换，体验共享池、认领冲突、批注和脱敏导出；
4. 对照 collaboration/sandbox-collaboration-demo.json 检查共享论文 6 篇、认领 2 条、批注 9 条。

沙盒数据是插件自带虚构 fixture，不是真实合作者记录。

### C. 单篇公开论文导入（会访问公共 API 与模型）

1. 在文献追踪面板手动导入，或对 Agent 调用 scholar_paper(action=import)：
   - 题名：Attention Is All You Need
   - 链接：https://arxiv.org/abs/1706.03762
2. 等 metadata 与独立 Agent 分析完成；
3. 执行 scholar_paper(action=export)，对照 samples/scholar-paper-import.md 检查标题、公开来源、证据范围、方法与原始链接；
4. 重复导入应返回 duplicate，不重复建卡。

## 9. 到哪里核对结果

| 要核对什么 | 位置 |
| --- | --- |
| 本次离线核验是否通过 | results/verification-summary.json、results/run.log |
| 真实批次计数与题录 | real-use/scholar-pipeline.sanitized.json |
| 真实批次可读摘要 | real-use/monthly-summary.sanitized.md |
| 脱敏规则与源文件哈希 | real-use/sanitization-receipt.json |
| 沙盒协作演示 | collaboration/sandbox-collaboration-demo.json |
| 插件代码是否被改过 | docs/validation/plugin-integrity.json + plugin/SHA256SUMS |
| 单篇样例 | samples/scholar-paper-import.md |
| 统计图 | results/actual-use-overview.svg |

## 10. 真实使用情况与收益（如实说明）

这份提交包含作者本人的真实运行投影，但不包含任何个人信息：

- 2026-12-03 的成功批次：7 篇 Scholar 文献入库（5 篇 Research、2 篇 Review）；全部为摘要/元数据证据；6 篇 Agent 分析完成，1 篇失败并保留失败状态；3 篇标记不感兴趣，1 篇推送团队。
- 74 条过滤日志：kept 9、dropped 6、error 59。error 主要是本机 DNS/网络不可达（imap.gmail.com）与早期账号未绑定，已作为失败模式保留，不伪装成成功。
- 自动发现 4 位关注作者，后续同步可直接命中。
- 团队云空间现有 2 位成员：作者本人与另一位合作者；1 篇共享文献已由第二位成员认领，1 条批注由作者留下。沙盒协作演示仍是虚构数据。

收益方面只陈述可核对的事实：去重避免重复建卡、证据范围随卡片保留、失败可重试、导出可交接。没有做严格的前后秒表对照，因此不声称固定节省小时数或百分比。

必须明确：本题“真实使用”维度要求至少一位实际合作者。第二位成员已实际认领 1 篇共享文献，满足最低证据；但目前只有 1 篇共享文献、1 次认领和 1 条批注，样本量很小，不能夸大成稳定的双人流程。沙盒数据仍标记 fixture=true。

## 11. 隐私与脱敏

提交包中不包含：

- 邮箱地址、账号名、OAuth/IMAP 凭据；
- 邮件主题、正文、附件、UID、水位；
- 成员姓名、昵称、memberId、头像；
- Supabase Project URL、Anon Key、Lab Space ID；
- DSH 分析 Session ID、本地绝对路径、SQLite 数据库、运行日志原文；
- 论文摘要原文与模型生成的分析正文。

real-use 只保留聚合计数与公开题录字段（题名、DOI、期刊、发表日期、类型、证据范围、分析状态、整数评分）。源数据目录没有复制进 ZIP；sanitization-receipt.json 只记录源文件名与哈希作为脱敏凭证。

src/verify_delivery.py 会扫描 reviewer 可见文本中的绝对用户路径、asp_ Token、Bearer JWT、Supabase secret、真实 Supabase URL 和私钥标记。

## 12. 插件未被修改的证据

- plugin/dsh-email/ 与 plugin/dsh-lab-scholar-collab/ 的 lib、templates 文件哈希，与构建时已安装的源码构建产物一致；
- docs/validation/plugin-integrity.json 记录了包内每个代码文件的 SHA-256；
- 没有改任何 .ts/.js/.yml/package.json；
- 仅做两项发行整理：
  1. 剔除本机 data/、config/cloud_config.local.json、.git、node_modules、测试输出；
  2. dsh-email 的 followed_authors.json 使用该插件发行说明中的空模板（避免把作者关注名单当作发行数据），不是代码改动。

## 13. 边界与未验证项

- 真实协作只有 1 篇共享文献、1 次第二位成员认领、1 条作者批注；样本量很小，尚未形成多次往返的完整闭环。
- 没有对真实 Supabase 项目做在线联调；云端 REST 只用本地模拟测试验证过。
- 真实 Gmail 同步在 2026-12-03 成功，之后本机网络/DNS 失败；失败状态保留在真实投影中。
- 7 篇真实文献都只有摘要/元数据证据，没有全文级结论。
- 没有做浏览器截图级的视觉验收；安装后需人工确认左侧入口、响应式与键盘焦点。
- 没有论文复现图；actual-use-overview.svg 是使用统计图，不是原图对照。
- 模型分析会消耗本机 DSH 模型额度；沙盒模式不调用模型。

## 14. 来源与许可

- dsh-email：上游 STARDUSTLC666/dsh-email（MIT），本包使用作者本地科研分支 1.0.1-scholar.4，保留 LICENSE、THIRD_PARTY_NOTICES.txt 与作者信息；
- dsh-lab-scholar-collab：本作品独立实现（MIT），复用 dsh-email 公开 API 读取已授权邮箱，不修改旧插件；
- 沙盒 fixture、示例论文与真实批次投影的来源和边界分别见 samples/README.md、real-use/README.md、collaboration/README.md。

## 15. 最短复现命令

~~~bash
cd challenge-8dcf809c
python3 src/run_verification.py
unzip -l ../challenge-8dcf809c.zip   # 若从平台下载 ZIP
~~~

如果要在另一台机器上重跑真实数据脱敏，需要把作者本机的 data 目录作为 --data-root 传给 src/prepare_evidence.py；该目录不在提交包内。
