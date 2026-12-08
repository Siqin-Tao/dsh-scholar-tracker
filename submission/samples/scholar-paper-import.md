# Attention Is All You Need



- Journal: neural information processing systems

- Published: 2017-06-12

- Authors: Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit, Llion Jones, Aidan N. Gomez, Łukasz Kaiser, Illia Polosukhin

- DOI: 10.48550/arxiv.1706.03762

- Evidence scope: abstract

- Relevance score: 52

- Research tags: Transformer, 注意力机制, 机器翻译, 序列转导, 编码器-解码器, WMT 2014, 成分句法分析, 训练效率



## One-sentence summary

该论文提出 Transformer——一种完全基于注意力机制、不使用循环和卷积的序列转导架构，在两个 WMT 2014 机器翻译任务上取得更高质量，同时显著提升并行性并降低训练成本，并在英语成分句法分析上展示了泛化能力。

## Background

摘要指出，当时主流的序列转导模型依赖复杂的循环或卷积神经网络，采用编码器-解码器结构，性能最好的模型还通过注意力机制连接编码器与解码器。作者由此提出一个更简单、完全依赖注意力的替代架构。需要注意：本条分析仅基于摘要（evidenceScope 为 abstract），未阅读全文，因此关于模型内部结构、训练细节与消融实验的信息均不在证据范围内。

## Scientific question

能否在完全去除循环与卷积的前提下，仅依靠注意力机制构建编码器-解码器式的序列转导模型，并在翻译质量、可并行性与训练成本上同时优于当时基于 RNN/CNN 的强基线？

## Main findings

- 在 WMT 2014 英德翻译任务上，模型取得 28.4 BLEU，比当时最好结果（包括集成模型）高出 2 BLEU 以上——这是摘要明确给出的证据。
- 在 WMT 2014 英法翻译任务上，单模型取得 41.8 BLEU，作者称其为新的单模型最优结果，且仅用 8 块 GPU 训练 3.5 天。
- 作者称该模型在质量更优的同时更具可并行性，训练所需时间显著少于文献中的最好模型（摘要未给出具体的硬件归一化对比细节）。
- 将模型应用于英语成分句法分析，在训练数据充足与有限两种设定下均成功，作者据此认为 Transformer 可泛化到翻译以外的任务。
- 摘要未报告参数量、推理延迟、长序列表现或错误分析等细节，这些结论无法从现有证据判断。

## Methods and evidence

- 研究对象：一种名为 Transformer 的新网络架构，完全基于注意力机制，不含循环与卷积（摘要原文表述）。
- 架构定位：属于编码器-解码器式序列转导框架，因为摘要提到现有模型“通过注意力机制连接编码器与解码器”，并说明本工作去掉了循环与卷积。
- 证据类型：两个机器翻译基准（WMT 2014 英德、英法）上的 BLEU 结果，加上一个跨任务迁移验证（英语成分句法分析）。
- 摘要层面未提供：多头注意力、自注意力、位置编码等具体组件描述，也没有超参数、消融实验、训练语料规模或统计显著性检验。以上均属于不可用信息，不应据本摘要断言。

## Innovations

- 提出完全摒弃循环与卷积、仅由注意力机制构成的序列转导架构，这是摘要层面可确认的核心主张。
- 在保持或超过当时最优翻译质量的同时，获得更高的并行性与更低的训练成本（摘要以 8 GPU、3.5 天训练的英法结果作为佐证）。
- 以单一架构同时覆盖机器翻译与成分句法分析，展示了注意力式架构的跨任务通用性；具体机制创新（如多头注意力）需查阅全文才能确认，摘要未展开。

## Limitations

- 证据范围限制：仅有摘要，无法核实模型结构细节、训练配置、消融实验与统计检验，因此本报告不对这些方面作出判断。
- 评价以 BLEU 为主，摘要未报告人工评估、其他自动指标或翻译错误的定性分析。
- 摘要中的“训练更快、成本更低”缺少硬件与实现细节的归一化说明，跨研究成本比较的可比性无法从摘要判断。
- 任务覆盖仅英德、英法翻译与英语成分句法分析，均为英语中心的高资源场景，低资源语言与长文档场景未被摘要提及。
- 摘要未讨论模型失效情形；关于注意力对序列长度呈二次复杂度的常见认识属于外部推断，而非本摘要给出的证据。

## Relationship to my research

由于研究者方向与关键词均未提供，只能按通用性作保守估计：本文是现代注意力架构的基础性工作，对涉及序列建模、机器翻译、文本生成或表征学习的研究具有明确的背景与方法价值；但它是否直接支持某个具体研究问题无法判断，故给出中等偏上的保守分数（约 52/100，属“背景相关”区间），若研究问题明确指向注意力架构或翻译系统，应上调至 80 以上。

## Experiments to borrow

- 在可比算力条件下复现摘要报告的 WMT 2014 英德 28.4 BLEU 与英法 41.8 BLEU，并记录达到该结果所需的 GPU 小时，以检验“训练成本更低”的主张。
- 做消融对照：分别构建仅注意力、含轻量循环、含轻量卷积的编码器-解码器变体，在同一数据与算力预算下比较 BLEU 与收敛速度。
- 将同一架构迁移到低资源语言对或领域外翻译，检验摘要未覆盖的数据效率问题。
- 复现英语成分句法分析实验，在完整训练集与受限训练集两种设定下对比注意力模型与循环基线的表现差异。
- 测量序列长度增长时的训练与推理开销曲线，补足摘要未涉及的长序列成本证据。
- 在翻译之外增加一个非英语中心任务，检验“仅注意力架构可通用”这一主张的边界。

## References



- [Original link](https://proceedings.neurips.cc/paper_files/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html)

- [manual-import](https://proceedings.neurips.cc/paper_files/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html) — title, url

- [openalex](https://proceedings.neurips.cc/paper_files/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html) — title, doi, authors, journal, publishedAt, abstract, url

## Metadata warnings



- crossref: No candidate passed exact DOI/title verification

- pubmed: PubMed returned no candidate identifiers

- europe-pmc: No candidate passed exact DOI/title verification
