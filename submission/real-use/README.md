# 真实使用投影（脱敏）

## 来源

作者本机已授权的 dsh-lab-scholar-collab 数据目录：

- data/personal/memberA/library.json
- data/personal/memberA/filter-log.json
- data/personal/memberA/settings.json
- data/personal/memberA/followed_authors.json
- data/exports/lab-collab-*.json（仅用于团队计数）

源文件没有复制进提交包；sanitization-receipt.json 记录文件名、字节数与 SHA-256，作为“确实来自本机运行数据”的凭证。

## 内容

- scholar-pipeline.sanitized.json：聚合计数 + 7 篇公开题录；
- monthly-summary.sanitized.md：同批次可读月报；
- sanitization-receipt.json：保留/删除字段与脱敏规则。

## 真实计数

- 入库 7 篇（Research 5、Review 2）；
- 证据范围全部 abstract；
- 分析完成 6、失败 1；
- 过滤日志 74 条（kept 9 / dropped 6 / error 59）；
- 自动发现作者 4 位；
- 标记不感兴趣 3 篇，推送团队 1 篇；
- 团队云空间成员 2 人、共享文献 1 篇、第二位成员认领 1 次、作者批注 1 条。

## 明确边界

个人文献批次是作者本人使用证据；团队云空间另有 1 次第二位成员的真实认领，但只有 1 篇共享文献，样本量很小。没有做严格的前后耗时对照，不声称节省固定小时数。59 条 error 主要是本机 DNS/网络失败与早期账号未绑定，已在 failure_modes 中保留。

## 重新生成

~~~bash
python3 src/prepare_evidence.py --data-root /path/to/dsh-lab-scholar-collab/data
~~~

脚本只读源目录，输出到本包的 real-use/ 与 collaboration/。再次运行会更新 capturedAt 与源文件哈希。
