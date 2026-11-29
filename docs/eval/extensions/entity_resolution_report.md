# 实体消歧与数据质量报告

## 1. 重名教师检测

共发现 **4 组重名教师**：

| 姓名 | 人数 | 混淆风险 | 学院 | 区分方式 |
| --- | ---: | --- | --- | --- |
| 杨旸 | 2 | 低 | 计算机学院·教授 / 人工智能学院·教授 | 用学院+职称区分 |
| 林树靖 | 2 | 中 | 自动化与感知学院·助理研究员 / 集成电路学院·助理研究员 | 用学院+职称区分 |
| 王辉 | 2 | 低 | 集成电路学院·教授 / 电气工程学院·教授 | 用学院+职称区分 |
| 赵阳 | 2 | 高 | 集成电路学院·副研究员 / 集成电路学院·副研究员 | 用学院+职称区分 |

### 消歧建议

在搜索和推荐结果中，重名教师应显示为「**姓名（学院，职称）**」：

- **杨旸**：
  - ID 90: `杨旸（计算机学院，教授）`
  - ID 969: `杨旸（人工智能学院，教授）`
  - 搜索建议：搜索时建议输入「姓名 + 学院名」或「姓名 + 拼音」来区分

- **林树靖**：
  - ID 357: `林树靖（自动化与感知学院，助理研究员）`
  - ID 594: `林树靖（集成电路学院，助理研究员）`
  - 搜索建议：搜索时建议输入「姓名 + 学院名」或「姓名 + 拼音」来区分

- **王辉**：
  - ID 668: `王辉（集成电路学院，教授）`
  - ID 868: `王辉（电气工程学院，教授）`
  - 搜索建议：搜索时建议输入「姓名 + 学院名」或「姓名 + 拼音」来区分

- **赵阳**：
  - ID 754: `赵阳（集成电路学院，副研究员）`
  - ID 755: `赵阳（集成电路学院，副研究员）`
  - 搜索建议：搜索时建议输入「姓名 + 学院名」或「姓名 + 拼音」来区分

## 2. 数据质量矛盾

| 问题 | 数量 | 占比 | 优先级 |
| --- | ---: | ---: | --- |
| paper_count_zero_but_has_papers | 18 |  | 高 |
| paper_count_gt0_no_papers | 49 |  | 高 |
| year_abnormal | 31 |  | 高 |
| h_index_gt_paper_count | 159 | 21% | 中 |
| h_index_no_citation | 42 |  | 中 |
| discipline_all_null | 773 | 773/773 | 低 |
| paper_citation_null | 10696 | 71% | 低 |

## 3. 修复计划

按优先级排列的修复建议（**以下 SQL 仅为建议，未执行**）：

### 1. paper_count_zero_but_has_papers（高优先级，18 条）

**原因**：paper_count 与实际论文数不一致，影响排序和评分
**建议**：18 位教师 paper_count=0 但库中有论文记录。修复建议：UPDATE 修正 paper_count。

```sql
UPDATE teachers SET paper_count = (SELECT COUNT(*) FROM papers WHERE papers.teacher_id = teachers.id) WHERE paper_count = 0 AND EXISTS (SELECT 1 FROM papers WHERE papers.teacher_id = teachers.id LIMIT 1);
```

### 2. paper_count_gt0_no_papers（高优先级，49 条）

**原因**：paper_count 虚高，误导学术能力评估
**建议**：49 位教师 paper_count>0 但库中无论文记录。可能原因：论文被删除但未更新 paper_count。修复建议：将 paper_count 设为 0，或补录缺失论文。

```sql
UPDATE teachers SET paper_count = 0 WHERE paper_count > 0 AND NOT EXISTS (SELECT 1 FROM papers WHERE papers.teacher_id = teachers.id);
```

### 3. year_abnormal（高优先级，31 条）

**原因**：异常年份影响时间序列分析和趋势检测
**建议**：31 篇论文年份异常（<1990 或 >2027）。修复建议：将异常年份设为 NULL 或修正为合理值。

```sql
UPDATE papers SET year = NULL WHERE year > 2027 OR year < 1990;
```

### 4. h_index_gt_paper_count（中优先级，159 条）

**原因**：h_index 逻辑矛盾，可能影响评分
**建议**：159 位教师 h_index > paper_count，可能原因：(a) h_index 包含不在库中的论文；(b) paper_count 只统计库内论文。修复建议：将 h_index 截断到 min(h_index, paper_count)，或标记为 h_index_capped。

```sql
UPDATE teachers SET h_index = paper_count WHERE h_index > paper_count AND paper_count IS NOT NULL AND paper_count > 0;
```

### 5. h_index_no_citation（中优先级，42 条）

**原因**：引用数缺失，影响引用维度评分
**建议**：42 位教师有 h_index 但无引用数。修复建议：从 Google Scholar 补录引用数，或暂时将 citation_count 设为 NULL 并在 UI 标注「未收录」。

```sql
-- 补录引用数需外部数据源，此处仅标记：
UPDATE teachers SET citation_count = NULL WHERE h_index > 0 AND (citation_count IS NULL OR citation_count = 0);
```

### 6. discipline_all_null（低优先级，773 条）

**原因**：学科字段完全为空，影响按学科筛选
**建议**：discipline 字段 773/773 为 NULL（100%）。修复建议：从 college 字段映射（如计算机学院 → 计算机科学），或从 research_directions 关键词推断。

```sql
UPDATE teachers SET discipline = CASE
  WHEN college LIKE '%计算机%' THEN '计算机科学'
  WHEN college LIKE '%电气%' THEN '电气工程'
  WHEN college LIKE '%机械%' THEN '机械工程'
  WHEN college LIKE '%材料%' THEN '材料科学'
  WHEN college LIKE '%生命%' THEN '生命科学'
  WHEN college LIKE '%化学%' THEN '化学'
  WHEN college LIKE '%物理%' THEN '物理学'
  WHEN college LIKE '%数学%' THEN '数学'
  ELSE NULL
END WHERE discipline IS NULL;
```

### 7. paper_citation_null（低优先级，10696 条）

**原因**：论文级引用缺失，影响论文排序
**建议**：10696/15083 (71%) 论文 citation_count 为 NULL。修复建议：从 Semantic Scholar / Crossref 批量补录。

```sql
-- 需外部 API 批量补录，无法用纯 SQL 修复
```

## 4. 分析

1. **重名教师**（4 组）是导师推荐系统的实际痛点：学生搜索「杨旸」可能看到多个结果，必须提供区分信息。建议在搜索结果卡片上始终显示学院和职称。
2. **h_index > paper_count**（159 人）是最常见的逻辑矛盾，说明 h_index 来源（Google Scholar 等）与 paper_count（库内统计）口径不一致。修复时应统一口径：要么都基于库内论文，要么都基于外部数据源。
3. **discipline 100% NULL** 意味着按学科筛选功能完全不可用，建议从 college 字段映射作为初始值。
4. **71% 论文引用为 NULL** 是最大数据缺口，但修复需外部 API（Semantic Scholar / Crossref），成本高，可列为后续改进。
