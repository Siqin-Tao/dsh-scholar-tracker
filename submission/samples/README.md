# 样例说明

## 1. scholar-paper-import.md

这是 dsh-email 的 scholar_paper 工具对一篇公开论文（Attention Is All You Need，arXiv:1706.03762）执行“手动导入 → 公开元数据核对 → 独立 Agent 分析 → 导出”的真实输出。

- 论文、作者、DOI、链接均为公开信息；
- 证据范围明确标为 abstract，未冒充全文；
- 可用来复测导入、去重、分析与 Markdown 导出链路；
- 不含会话 ID、邮箱、本地路径。

复测步骤见根 README 第 8 节 C。

## 2. sandbox/

这是 dsh-lab-scholar-collab 自带的虚构沙盒 fixture：

- personal.json：三位虚构成员的个人文献样例；
- team.json：共享池、主题、共享论文与批注样例。

所有姓名、单位、批注均为虚构，仅用于离线演示，不代表真实组会记录。插件首次进入沙盒时会把 team.json 排他复制到 data/sandbox/team-state.json，之后不再回写 fixture。
