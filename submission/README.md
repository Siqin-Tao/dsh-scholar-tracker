# 实测材料（参赛作品配套）

作品名称：**DSH Scholar Tracker · 文献追踪**
Attempt ID：**140730**

本目录是参评版本的实测材料，全部来自真实使用与真实执行记录，已做脱敏：

| 路径 | 内容 |
| --- | --- |
| [`real-use/scholar-pipeline.sanitized.json`](real-use/scholar-pipeline.sanitized.json) | 真实批次链路快照（抓取 → 过滤 → 元数据补全 → Agent 分析），只保留聚合计数、题录、DOI、证据范围与评分，已移除邮箱地址、成员名、邮件正文、摘要正文、分析会话 ID、本地路径 |
| [`real-use/monthly-summary.sanitized.md`](real-use/monthly-summary.sanitized.md) | 同一批次的月度汇总（脱敏版） |
| [`real-use/sanitization-receipt.json`](real-use/sanitization-receipt.json) | 脱敏回执：源文件哈希、保留字段与移除字段清单 |
| [`samples/scholar-paper-import.md`](samples/scholar-paper-import.md) | 单篇论文的真实导出样例 |
| [`trace/trace.jsonl`](trace/trace.jsonl) | 真实运行轨迹 |
| [`results/verification-summary.json`](results/verification-summary.json)、[`results/run.log`](results/run.log) | 校验结果与运行日志 |
| [`results/actual-use-overview.svg`](results/actual-use-overview.svg) | 实测使用概览图 |
| [`docs/validation/`](docs/validation/) | 插件完整性校验（文件哈希） |
| [`src/`](src/) | 生成与校验上述材料的脚本，可本地复跑 |
| `arm_manifest.json`、`characterization.json` | 作品画像与运行环境描述 |
| [`PACKAGE-README.md`](PACKAGE-README.md) | 原始提交包说明（保留原样，供对照） |

## 复现方式

1. 从 [Release](../../releases) 下载 `dsh-scholar-tracker-v1.0.0.tgz`，解压后作为 DSH 插件加载；
2. 在「设置 → 邮箱授权」填入自己的 IMAP / OAuth2 账号；
3. 运行校验脚本核对材料：

```bash
python3 src/verify_delivery.py
python3 src/run_verification.py
```

> 约定：真实用户数据不入库。上述材料均不含邮箱地址、账号、令牌、原始邮件与本地绝对路径。
