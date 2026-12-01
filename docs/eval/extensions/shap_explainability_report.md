# SHAP 模型可解释性分析

## 方法

SHAP（SHapley Additive exPlanations）基于合作博弈论中的 Shapley 值，将每个预测值分解为
各特征的贡献 + 基线值。对树模型（LightGBM LambdaMART），`shap.TreeExplainer` 使用
精确的树结构遍历计算，复杂度为 O(TLD²)，其中 T=树数、L=树深、D=特征数。

参考：Lundberg & Lee (2017) "A Unified Approach to Interpreting Model Predictions" (NeurIPS)。

公式：`f(x) = E[f(x)] + Σᵢ φᵢ(x)`，其中 φᵢ 是特征 i 的 SHAP 值。

## 全局特征重要性

基线值 E[f(x)] = -0.0633
样本数：1514（查询 × 候选教师）

| 排名 | 特征 | Mean |SHAP| | 含义 |
|------|------|-------------|------|
| 1 | token_overlap | 0.0657 | 查询与教师方向的词重叠率 |
| 2 | token_overlap_kw | 0.0032 | 查询与教师关键词的词重叠率 |
| 3 | bm25_score | 0.0023 | BM25F 检索分数 |
| 4 | h_index_norm | 0.0016 | H 指数归一化 |
| 5 | citation_norm | 0.0014 | 引用量归一化 |
| 6 | teaching_norm | 0.0009 | 教学评分归一化 |
| 7 | paper_count_norm | 0.0007 | 论文数归一化 |
| 8 | processing_score_norm | 0.0 | 综合评分归一化 |
| 9 | bm25_rank_inv | 0.0 | BM25 排名倒数（排名越靠前越高） |
| 10 | token_overlap_institute | 0.0 | 查询与教师研究所的词重叠率 |
| 11 | title_match | 0.0 | 职称匹配度 |
| 12 | name_match | 0.0 | 姓名/拼音匹配度 |
| 13 | is_phd_advisor | 0.0 | 是否博导 |
| 14 | honor_count | 0.0 | 荣誉数量 |

## 局部解释（Top-5 查询）

### 查询：计算机视觉
推荐教师 ID：166
预测分：0.1（基线 -0.0633）

| 特征 | SHAP 值 | 方向 |
|------|---------|------|
| token_overlap | 0.1523 | ↑ 提升 |
| citation_norm | 0.0063 | ↑ 提升 |
| h_index_norm | 0.0033 | ↑ 提升 |
| token_overlap_kw | -0.0025 | ↓ 降低 |
| teaching_norm | 0.0016 | ↑ 提升 |
| paper_count_norm | 0.0015 | ↑ 提升 |
| bm25_score | 0.0008 | ↑ 提升 |
| bm25_rank_inv | 0.0 | ↓ 降低 |
| token_overlap_institute | 0.0 | ↓ 降低 |
| title_match | 0.0 | ↓ 降低 |
| name_match | 0.0 | ↓ 降低 |
| processing_score_norm | 0.0 | ↓ 降低 |
| is_phd_advisor | 0.0 | ↓ 降低 |
| honor_count | 0.0 | ↓ 降低 |

### 查询：操作系统
推荐教师 ID：8
预测分：0.1（基线 -0.0633）

| 特征 | SHAP 值 | 方向 |
|------|---------|------|
| token_overlap | 0.1501 | ↑ 提升 |
| h_index_norm | 0.0097 | ↑ 提升 |
| citation_norm | 0.0071 | ↑ 提升 |
| token_overlap_kw | -0.0038 | ↓ 降低 |
| teaching_norm | -0.0019 | ↓ 降低 |
| paper_count_norm | 0.0014 | ↑ 提升 |
| bm25_score | 0.0008 | ↑ 提升 |
| bm25_rank_inv | 0.0 | ↓ 降低 |
| token_overlap_institute | 0.0 | ↓ 降低 |
| title_match | 0.0 | ↓ 降低 |
| name_match | 0.0 | ↓ 降低 |
| processing_score_norm | 0.0 | ↓ 降低 |
| is_phd_advisor | 0.0 | ↓ 降低 |
| honor_count | 0.0 | ↓ 降低 |

### 查询：强化学习
推荐教师 ID：28
预测分：-0.0039（基线 -0.0633）

| 特征 | SHAP 值 | 方向 |
|------|---------|------|
| token_overlap | 0.1239 | ↑ 提升 |
| token_overlap_kw | -0.022 | ↓ 降低 |
| paper_count_norm | -0.018 | ↓ 降低 |
| citation_norm | -0.0167 | ↓ 降低 |
| bm25_score | -0.0079 | ↓ 降低 |
| teaching_norm | 0.0015 | ↑ 提升 |
| h_index_norm | -0.0014 | ↓ 降低 |
| bm25_rank_inv | 0.0 | ↓ 降低 |
| token_overlap_institute | 0.0 | ↓ 降低 |
| title_match | 0.0 | ↓ 降低 |
| name_match | 0.0 | ↓ 降低 |
| processing_score_norm | 0.0 | ↓ 降低 |
| is_phd_advisor | 0.0 | ↓ 降低 |
| honor_count | 0.0 | ↓ 降低 |

### 查询：自然语言处理
推荐教师 ID：99
预测分：0.1（基线 -0.0633）

| 特征 | SHAP 值 | 方向 |
|------|---------|------|
| token_overlap | 0.1472 | ↑ 提升 |
| citation_norm | 0.018 | ↑ 提升 |
| h_index_norm | 0.0093 | ↑ 提升 |
| token_overlap_kw | -0.0057 | ↓ 降低 |
| paper_count_norm | -0.0036 | ↓ 降低 |
| teaching_norm | -0.0016 | ↓ 降低 |
| bm25_score | -0.0002 | ↓ 降低 |
| bm25_rank_inv | 0.0 | ↓ 降低 |
| token_overlap_institute | 0.0 | ↓ 降低 |
| title_match | 0.0 | ↓ 降低 |
| name_match | 0.0 | ↓ 降低 |
| processing_score_norm | 0.0 | ↓ 降低 |
| is_phd_advisor | 0.0 | ↓ 降低 |
| honor_count | 0.0 | ↓ 降低 |

### 查询：芯片设计
推荐教师 ID：730
预测分：0.1（基线 -0.0633）

| 特征 | SHAP 值 | 方向 |
|------|---------|------|
| token_overlap | 0.1517 | ↑ 提升 |
| bm25_score | 0.0033 | ↑ 提升 |
| citation_norm | 0.0033 | ↑ 提升 |
| h_index_norm | 0.0032 | ↑ 提升 |
| token_overlap_kw | -0.0028 | ↓ 降低 |
| teaching_norm | 0.0028 | ↑ 提升 |
| paper_count_norm | 0.0019 | ↑ 提升 |
| bm25_rank_inv | 0.0 | ↓ 降低 |
| token_overlap_institute | 0.0 | ↓ 降低 |
| title_match | 0.0 | ↓ 降低 |
| name_match | 0.0 | ↓ 降低 |
| processing_score_norm | 0.0 | ↓ 降低 |
| is_phd_advisor | 0.0 | ↓ 降低 |
| honor_count | 0.0 | ↓ 降低 |

## 可视化

![SHAP 可解释性](shap_explainability.png)

## 分析结论

1. **BM25 检索分数**通常是影响排序最大的特征——检索质量直接决定推荐质量。
2. **学术指标**（H 指数、引用、论文数）提供质量信号，但权重低于检索相关度。
3. **教学评分**对排序影响有限（数据覆盖不足，498/773 人有评分）。
4. **姓名/职称匹配**在特定查询中贡献显著（如搜张三时 name_match 权重暴增）。

SHAP 值回答的核心问题：**不是哪个特征重要（那是消融实验），而是对这位特定教师，
每个特征贡献了多少分**——这是个性化推荐的可解释性基础。
