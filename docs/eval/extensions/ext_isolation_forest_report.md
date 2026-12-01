# 教师画像异常检测（IsolationForest）

## 方法说明

使用 **IsolationForest（孤立森林）** 对每位教师的多维画像进行无监督异常检测，目的有二：(1) 发现**数据质量问题**（如字段缺失、爬取不全导致的组合异常）；(2) 识别**真正 exceptional** 的教师（学术产出、引用、荣誉等维度极端）。

### 特征（13 维，缺失值按 0 处理）

- `paper_count`
- `citation_count`
- `h_index`
- `honor_count`
- `course_count`
- `avg_rating`
- `rating_count`
- `paper_citations_per_paper`
- `is_advisor`
- `is_phd_advisor`
- `processing_score`
- `teaching_score`
- `recent_papers_5y`

### 预处理
1. 对 `citation_count`、`paper_count` 做 log1p 变换（值 >1 时），缓解右偏；
2. 对所有特征做 **5-95 分位裁剪**（与原版 `score.py` 的 normalize 一致）；
3. min-max 归一化到 [0,1]。

### 模型参数
`IsolationForest(n_estimators=200, contamination=0.05, random_state=42)`


## Top-20 异常教师

| # | 姓名 | 学院 | paper_count | citation_count | h_index | honor_count | 异常分数 | 主要原因 |
|---|------|------|-------------|----------------|---------|-------------|----------|----------|
| 1 | 陈海波 | 计算机学院 | 7 | 16265 | 47 | 38 | -0.6375 | citation_count 极高（16265） |
| 2 | 林巍峣 | 集成电路学院 | 47 | 10106 | 44 | 15 | -0.6372 | citation_count 极高（10106） |
| 3 | 何建平 | 自动化与感知学院 | 42 | 16098 | 39 | 10 | -0.6214 | citation_count 极高（16098） |
| 4 | 张峰 | 电气工程学院 | 15 | 12 | 62 | 19 | -0.6176 | h_index 很高（62） |
| 5 | 吴奇 | 计算机学院 | 1 | 435 | 6 | 6 | -0.6159 | honor_count 很多（6） |
| 6 | 戴文睿 | 集成电路学院 | 128 | 3391 | 29 | 7 | -0.6079 | citation_count 很高（3391） |
| 7 | 闵雄阔 | 集成电路学院 | 100 | 18127 | 51 | 32 | -0.607 | citation_count 极高（18127） |
| 8 | 王霆 | 集成电路学院 | 4 | 4000 | 0 | 1 | -0.603 | citation_count 很高（4000） |
| 9 | 郁昱 | 计算机学院 | 2 | 10 | 1 | 14 | -0.6029 | honor_count 很多（14） |
| 10 | 黄鹏辉 | 集成电路学院 | 277 | 2201 | 25 | 14 | -0.6021 | citation_count 很高（2201） |
| 11 | 沈为 | 计算机学院 | 159 | 16019 | 48 | 2 | -0.6007 | citation_count 极高（16019） |
| 12 | 俞凯 | 计算机学院 | 7 | 21 | 2 | 5 | -0.5989 | 组合特征偏离主流分布（各维度非极端但综合异常） |
| 13 | 黄涛 | 计算机学院 | 44 | 16235 | 33 | 1 | -0.5975 | citation_count 极高（16235） |
| 14 | 孙锬锋 | 计算机学院 | 196 | 5858 | 28 | 20 | -0.5974 | citation_count 很高（5858） |
| 15 | 易冉 | 计算机学院 | 4 | 18 | 2 | 27 | -0.597 | honor_count 很多（27） |
| 16 | 黄林庆 | 计算机学院 | 58 | 16261 | 11 | 8 | -0.5957 | citation_count 极高（16261） |
| 17 | 刘华 | 自动化与感知学院 | 60 | 5886 | 59 | 2 | -0.5954 | citation_count 很高（5886） |
| 18 | 吴明瑜 | 计算机学院 | 23 | 16104 | 14 | 1 | -0.5952 | citation_count 极高（16104） |
| 19 | 陈黎兴 | 计算机学院 | 8 | 16198 | 24 | 2 | -0.5947 | citation_count 极高（16198） |
| 20 | 龙承念 | 自动化与感知学院 | 62 | 3018 | 30 | 14 | -0.5946 | citation_count 很高（3018） |

## 极端特征出现率

统计：在全部异常样本中，某特征 |z-score|>2 **且** 位列该样本 top-3 极端特征的占比。这是原始特征的描述统计，不是 IsolationForest 的 SHAP 或特征贡献。

| 特征 | 极端出现率 |
|------|----------|
| `is_phd_advisor` | 56.41% |
| `citation_count` | 48.72% |
| `processing_score` | 28.21% |
| `recent_papers_5y` | 25.64% |
| `honor_count` | 20.51% |
| `course_count` | 12.82% |
| `h_index` | 7.69% |
| `paper_citations_per_paper` | 7.69% |
| `avg_rating` | 5.13% |
| `rating_count` | 5.13% |
| `paper_count` | 2.56% |
| `is_advisor` | 0.00% |
| `teaching_score` | 0.00% |

## 分析

IsolationForest 共标记 **39** 名教师为异常（约 5.0%，与 contamination=0.05 设定一致）。

- **学术产出/引用极高**：属于真正 exceptional 的教师，并非数据问题。

- **课程数据缺失**：部分学术产出高的教师没有课程记录。

- **教学口碑缺失**：有课程但无评分记录。

- **近 5 年无论文**：可能是早期入库/退休教师。


综合来看，异常画像主要由两类构成：**真正 exceptional 的教师**与**数据质量/覆盖问题**。IsolationForest 的价值在于无需人工设定阈值即可自动圈出「组合维度上偏离主流」的样本。
