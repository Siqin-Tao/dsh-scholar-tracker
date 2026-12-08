# 验证材料说明

## plugin-integrity.json

记录 plugin/ 下两个解包插件的每个代码/资源文件 SHA-256。生成方式：

1. 从已安装源码目录构建并打包；
2. 解包后逐文件计算 SHA-256；
3. 与已安装源码的 lib/templates 逐文件比较，确认一致后才写入。

它用于证明“插件代码没有被改动”。发行整理只剔除本机数据/配置，并把 dsh-email 的 followed_authors.json 换成该插件发行设计中的空模板。

## 本次离线核验

运行 python3 src/run_verification.py 会：

- 校验两个 tgz 与解包目录逐文件一致；
- 校验 plugin-integrity.json；
- 校验 README 包含实测版本、安装顺序和隐私边界；
- 校验真实批次计数、字段白名单、团队单人状态；
- 校验沙盒演示 fixture=true；
- 扫描 reviewer 可见文本中的绝对用户路径、Token、Supabase secret、真实 URL、私钥标记；
- 生成 results/verification-summary.json、results/actual-use-overview.svg、results/run.log、trace/trace.jsonl。

## 没有做什么

- 没有浏览器截图级的视觉验收；
- 没有真实 Supabase 多成员在线联调；
- 没有第二位真实合作者记录；
- 没有论文原图复现。

这些都在根 README 的“边界与未验证项”中列明，不能用离线 PASS 替代。
