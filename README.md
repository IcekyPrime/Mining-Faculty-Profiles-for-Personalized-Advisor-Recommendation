# Mining Faculty Profiles for Personalized Advisor Recommendation

A Flask + SQLite advisor-recommendation web app for students. Built around three core capabilities: **structured retrieval, multi-dimensional scoring, and network-based insight analysis** — all running in a single service with no external dependencies.

## Quick Start

```bash
# Method 1: one-click launch (auto-creates venv, installs deps, starts on :8765)
run.bat

# Method 2: manual
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
python run_pipeline.py          # optional: one-time data pipeline (keyword → cluster → topic → community → score)
.venv\Scripts\python launcher.py
```

Then open [http://127.0.0.1:8765](http://127.0.0.1:8765). `run.bat` supports `--no-browser` and a custom port.

## Feature Overview

### 1. Structured Retrieval (BM25F + Topic Hybrid)

| Item | Detail |
|---|---|
| Algorithm | **BM25F** multi-field weighted retrieval (directions 2.0, keywords 1.8, papers 1.6, courses 1.2, college 1.0, name 0.9) + **NMF topic model** (K=8) two-way fusion |
| Parameters | BM25 k1=1.5, b=0.75; topic fusion weight 0.35 |
| Indexing | **Teacher-centric**: paper titles and course names are rolled up into the teacher record for multi-field scoring (not independent indices) |
| Index rebuild | Auto-rebuilds when `mentor.db` mtime/size changes; `search_corpus` uses `@lru_cache` keyed on `(path, mtime, size)` |
| Chinese handling | Light segmentation: Chinese bigrams + English/CJK tokens (no jieba dependency) |
| Synonym expansion | Built-in direction synonym table (~40+ entries), e.g. `CV` / `计算机视觉` / `视觉` all hit the same concept |
| Evaluation | 10-query gold standard set: BM25 NDCG@10 **0.733**, two-way hybrid **0.770** |
| Course retrieval | BM25 over `courses.course_name` + teacher fallback, supports `?course_only=1` |

### 2. Multi-dimensional Scoring

Scoring is computed in two layers.

**Processing layer** (`run_pipeline.py`, written to `processing` table, **not** in the Flask hot path):

| Step | Method | Output |
|---|---|---|
| Keyword extraction | TF-IDF (sklearn) + domain lexicon | `processing.keywords` (top 20) |
| Text clustering | KMeans (K=24), TF-IDF vectors | `processing.cluster` |
| Topic modeling | NMF (K=8) on teacher text | `data/exports/topics.json` |
| Collaboration network | Paper co-authorship (min 2 co-authored papers) → `collab_edges.csv` | 729 nodes / 2,938 edges |
| Community detection | Louvain on collaboration graph | `processing.community` |
| Personal PageRank | NetworkX Personalized PageRank (alpha=0.85) | `processing.pagerank` |
| HITS | HITS on the same collaboration graph | `processing.hits_authority` / `hits_hub` |
| Teaching score | Course rating (weight 0.6) + course count (0.4), z-scored | `processing.teaching_score` |
| Final score | 0.2×citation + 0.15×H-index + 0.35×papers + 0.1×teaching + 0.2×collab | `processing.score` (0-100) |

**API layer** (`app/mining.py`, read from `processing` table on every request, **no heavy computation**):

- `scores_map`: reads `processing` table → `combine_scores` → returns `{teacher_id: score}`
- `score_breakdown`: computes four-dimension breakdown from `teachers` + `courses` tables
- `similar_pairs`: **TF-IDF + cosine similarity** on teacher text (top 8 per teacher, ≥0.6), results cached in `data/exports/similar_pairs.json` (rebuilt when `mentor.db` changes)
- `association_rules`: **Apriori** on teacher keyword tags, support ≥0.05, confidence ≥0.6, lift ≥1.5
- `anomalies`: z-score on H-index (|z|>3), teaching coverage, research direction sparsity

### 3. Collaboration Network Insights

| Metric | Method |
|---|---|
| Degree / Betweenness / Clustering coefficient | NetworkX on the collaboration graph (729 nodes / 2,938 edges, min 2 co-authored papers) |
| Personal PageRank | NetworkX Personalized PageRank (alpha=0.85), per-teacher score |
| HITS authority / hub | HITS on the same graph |
| Bridge edges | Betweenness > 2× median AND edge weight ≥ 3 |
| Top-N | Top 50 by each metric, exposed via `GET /api/network/*` |

### 4. Advisor Recommendation (Optional Reranking)

LightGBM LambdaMART re-ranker, **off by default**. Enable via Settings → "Enable LTR" (or `?ltr=1`).

| Item | Detail |
|---|---|
| Model | LightGBM LambdaMART (ranker), trained on pseudo-labels (relevance score as 0-4 grade) |
| Features | 18-dim: 7 profile (log-capped) + 3 network (pPR / HITS / degree) + 8 retrieval (BM25 / topic / field-hit counts) |
| Training | `run_pipeline.py --ltr`, artifacts in `data/exports/` (`lgbm_model.txt` / `.json` / `.npz` / `lgbm_features.json`) |
| Runtime | `LTRCache` loads on startup (or on-demand); ~5-10 ms rerank on the top-60 candidates |
| Fallback | Falls back to two-way hybrid ranking automatically when no trained model exists |

### 5. Course Search

BM25 over `courses.course_name` + teacher fallback. Returns `courses` / `teachers` / `suggestions`. Supports `?course_only=1`.

### 6. Student Preferences (Optional)

Students can set preferences in the "My Preferences" panel:

- **Research direction**: keyword search against teacher directions
- **H-index / citation range**: slider filters
- **Title**: dropdown (professor / associate professor / assistant professor)
- **Advisor status**: checkbox filter
- **Teaching rating range**: slider filters

All preferences are applied as API query parameters and **do not modify the base ranking**.

### 7. Course Data Import

`POST /api/import/courses` for batch course data ingestion. Supports JSON/Excel/CSV; auto-maps fields (teacher name → ID); dry-run preview before commit.

### 8. AI Query (Optional)

`POST /api/ai/query` — an LLM-powered natural-language advisor finder. Requires configuring an AI key in Settings.

### 9. Data Import

- **Bulk import** (`/workspace`): Excel/CSV/JSON, rule-based cleaning + validation + transactional commit
- **AI review** (optional): local Qwen / online model to supplement and validate imported fields

### 10. Data Pipeline (`run_pipeline.py`)

One-command end-to-end pipeline: data quality check → keyword extraction → text clustering → NMF topic modeling → collaboration network → community detection → score computation → LTR model training (optional).

```bash
python run_pipeline.py            # full pipeline
python run_pipeline.py --ltr      # + LTR model training
```

### 11. Data Crawler

`crawler/` contains 7 crawlers (faculty directory, CS department, course community, Crossref, arXiv, OpenAlex, Google Scholar). **All are off by default** — the core system does not require network access.

### 12. AI Assistant

`assistant/` — RAG + LLM advisor assistant. Requires API key + local Qwen or online model.

## Data Overview

- `data/db/mentor.db` (~14.5 MB)
  - `teachers`: 773 faculty (ID / name / pinyin / college / title / research directions / advisor status / H-index / citations / paper count / honors / email / homepage / personal page / discipline)
  - `papers`: 15,083 records (title / authors JSON / year / venue / citation count)
  - `courses`: 1,663 records (course name / code / rating / rating count / rating score / semester)
  - `processing`: teacher_id (PK) + keywords / cluster / community / pagerank / hits_authority / hits_hub / score / teaching_score / teaching_count / teaching_imputed / score_v2 / score_coverage / score_parts / topic_primary / topic_label / topic_distribution

## Project Structure

```
├── app/                        # Flask main service
│  ├── app.py                   # Entry: creates Flask app, registers routes
│  ├── api.py                   # Core REST API (search / detail / courses / network / scores)
│  ├── services.py              # Data access layer (SQLite, LRU cache)
│  ├── mining.py                # Scoring / similarity / association rules / anomaly detection
│  ├── retrieval.py             # BM25F multi-field weighted retrieval
│  ├── insights.py              # Collaboration network insights (PageRank / HITS / bridges)
│  ├── ai_api.py / ai_config.py # AI settings persistence and endpoints
│  ├── ai_client.py             # LLM client (local Qwen / OpenAI-compatible)
│  ├── ai_search.py             # AI query → structured search
│  ├── ai_enrich.py             # AI field supplementation
│  ├── ai_store.py              # AI store (cache)
│  ├── import_api.py            # Data import endpoints
│  ├── import_engine.py         # Import engine (parse → clean → preview → commit)
│  ├── import_store.py          # Import store
│  ├── import_ai.py             # AI review for imports
│  ├── config.py                # Centralized config (port / path / weights)
│  ├── db.py                    # SQLite connection and schema
│  ├── templates/               # 4 HTML templates (index / workspace / settings / error)
│  └── static/
│     ├── css/                  # 10 CSS files (app-shell / style / tabs / workspace / AI / chat / hero / features / search)
│     └── js/                   # 17 JS files (app / tabs / workspace / insights / detail / i18n / AI / chat / palette / shortlist / progress / suggest / highlight / sort / echarts)
├── assistant/                  # AI advisor assistant (10 modules: RAG / NLU / LLM / tools / agent / answer / store / API)
├── crawler/                    # 7 crawlers (directory / CS / course / Crossref / arXiv / OpenAlex / Scholar)
├── data/
│  ├── db/mentor.db             # Core database (~14.5 MB)
│  ├── db/backup/               # 16 incremental backups
│  ├── exports/                 # 22 files: scores / scores_v2 / score_breakdown / keywords / clusters / communities / similar_pairs / collab_edges.csv / collab_summary / topics.json / pinyin_index.json / association_rules / data_quality / integration_report / merge_report / restore_report / 导师信息补录模版 / 缺失信息.csv
│  ├── raw/                     # Crawler cache (crossref / arxiv / homepages, empty)
│  ├── imports/                 # 5 import JSON files
│  ├── mining/lexicon.json      # Domain lexicon (keyword extraction)
│  └── ai/                      # AI data store
├── docs/
│  ├── architecture.md / data_dictionary.md / deployment.md / development.md / api.md
│  ├── screenshots/             # 4 screenshots
│  └── eval/
│     ├── queries.json           # 10-query gold standard set
│     ├── results.md             # Retrieval evaluation results
│     ├── extensions_report.md   # Course extension summary report
│     └── extensions/            # 28 files: per-extension JSON + MD + PNG
├── processing/                 # 9 processing modules (keyword / cluster / topic / network / community / score / scoring / quality / topic_model)
├── scripts/                    # 8 standalone analysis scripts
├── tests/                      # 17 test files
├── mobile/                     # Mobile page
├── mentor-selection-design/    # Design docs
├── environment/environment.yml # Conda environment
├── run.bat                     # One-click launcher
├── run_pipeline.py             # Data pipeline entry
├── launcher.py                 # Launcher (venv → deps → start)
├── db.py                       # Root-level DB init (for pipeline)
├── requirements.txt            # Production dependencies (12 packages)
├── requirements-dev.txt        # Dev dependencies (pytest / lightgbm / shap / jieba / pypinyin)
├── pyproject.toml
└── Makefile
```

## REST API

| Method | Path | Description |
|---|---|---|
| GET | `/api/search?q=&page=` | BM25F + topic hybrid search (supports `ltr=1` / `course_only=1` / preference params) |
| GET | `/api/teachers/<id>` | Teacher detail (profile / papers / courses / similar / related / network) |
| GET | `/api/courses?q=&page=` | Course search |
| GET | `/api/network/summary` | Network overview (nodes / edges / avg degree) |
| GET | `/api/network/top?metric=&limit=` | Top-N by metric (degree / betweenness / pr / hits_authority / hits_hub / clustering) |
| GET | `/api/network/bridges` | Bridge edges (betweenness > 2× median, weight ≥ 3) |
| GET | `/api/scores` | Teacher scores `{id: score}` |
| GET | `/api/scores/breakdown` | Four-dimension score breakdown (citation / H-index / papers / teaching) |
| GET | `/api/similar` | Similar teachers (TF-IDF cosine, top 8, ≥0.6) |
| GET | `/api/association` | Association rules (Apriori) |
| GET | `/api/anomalies` | Anomaly detection (z-score) |
| GET | `/api/stats` | Data statistics (teacher / paper / course / rating counts) |
| GET | `/api/health` | Health check |
| POST | `/api/ai/query` | AI natural-language search (requires key) |
| POST | `/api/import/courses` | Batch course import |
| POST | `/api/import/teachers` | Bulk teacher import (workspace) |
| POST | `/api/ai/config` | AI config save |

Full API reference: [`docs/api.md`](docs/api.md).

## Course Knowledge-Point Extensions

All extensions are independent scripts in `scripts/` and **do not modify the existing program**.

### Extension 1: LTR Learning-to-Rank Re-ranking (Optional)

LightGBM LambdaMART re-ranker for the base ranking pipeline. Off by default. See §4 above for details.

### Extension 2: Association Rules Mining (Apriori)

Mines "research direction A → research direction B" co-occurrence rules on teacher keyword tags.
- Algorithm: **Apriori** (mlxtend), support ≥0.05, confidence ≥0.6, lift ≥1.5
- Top 12 rules by lift
- Report: [`docs/eval/extensions/ext_ltr_report.md`](docs/eval/extensions/ext_ltr_report.md)

### Extension 3: Personalized PageRank (PPR)

Per-teacher personal PageRank on the collaboration network.
- Algorithm: **NetworkX Personalized PageRank** (alpha=0.85), each teacher's score reflects their influence in the global network
- Output: `processing.pagerank` column
- Report: [`docs/eval/extensions/ext_ltr_report.md`](docs/eval/extensions/ext_ltr_report.md) (PPR section)

### Extension 4: Anomaly Detection

Z-score based anomaly detection.
- H-index anomaly: |z| > 3 on log-transformed H-index
- Teaching coverage: teachers with high score but no course records
- Research direction sparsity: teachers with empty or very short direction fields
- Report: [`docs/eval/extensions/ext_anomalies.json`](docs/eval/extensions/ext_anomalies.json)

### Extension 5: Network Centrality Metrics

Full centrality analysis on the collaboration graph.
- **Degree**, **Betweenness**, **Clustering coefficient** (NetworkX)
- **Personal PageRank** (alpha=0.85), **HITS** (authority / hub)
- **Bridge edges**: betweenness > 2× median AND weight ≥ 3
- Top-50 by each metric, network overview (729 nodes / 2,938 edges / avg degree 8.06)
- Report: [`docs/eval/extensions/network_centrality_report.md`](docs/eval/extensions/network_centrality_report.md) + [PNG](docs/eval/extensions/network_centrality.png)

### Extension 6: Feature Importance & Ablation Study

- **Feature importance**: LightGBM model feature importance (if LTR model exists), else heuristic importance from score breakdown
- **Ablation study**: remove each score dimension one at a time, measure NDCG@10 drop
- Report: [`docs/eval/extensions/ext_ablation_results.json`](docs/eval/extensions/ext_ablation_results.json)

### Extension 7: Time-Decay & Quality Metrics

- **Time-decay scoring**: papers weighted by `exp(-λ × age)` with λ=0.05 (half-life ~14 years)
- **FWCI-like metric**: citation count / expected citations for the year (proxy for Field Weighted Citation Impact)
- Report: [`docs/eval/extensions/ext_time_decay_scores.json`](docs/eval/extensions/ext_time_decay_scores.json) + [`ext_fwci_scores.json`](docs/eval/extensions/ext_fwci_scores.json)

### Extension 8: Student Preference Profiles

- **Student profiles**: define 5 prototype student types (CS research / teaching-focused / interdisciplinary / early-career / high-impact)
- Each profile maps to preference parameters (direction keywords, H-index range, title, advisor status, teaching rating)
- Evaluated against the 10-query gold standard set
- Report: [`docs/eval/extensions/ext_student_profiles_results.json`](docs/eval/extensions/ext_student_profiles_results.json)

### Extension 9: SHAP Explainability

- **SHAP** (TreeExplainer) on the LightGBM LTR model
- Global feature importance (mean |SHAP|)
- Per-teacher local explanation (top 5 SHAP values)
- Report: [`docs/eval/extensions/shap_explainability_report.md`](docs/eval/extensions/shap_explainability_report.md) + [JSON](docs/eval/extensions/shap_explainability.json) + [PNG](docs/eval/extensions/shap_explainability.png)

### Extension 10: PCA Visualization

- **PCA** (3-component) on the 4-dimension score breakdown + network features
- Variance explained ratio
- Colored by college, annotated by H-index
- Report: [`docs/eval/extensions/pca_visualization.json`](docs/eval/extensions/pca_visualization.json) + [PNG](docs/eval/extensions/pca_visualization.png)

### Data Mining Course Extensions (v2.9)

5 additional data mining extensions, all in `scripts/`, **no modification to the existing program**.

| Script | Method | Key Result |
|---|---|---|
| `knowledge_graph_search.py` | Heterogeneous graph (teacher / topic / paper / course) multi-hop BFS expansion + BM25F / topic / KG 3-way fusion | NDCG@10: 0.733 (BM25) → **0.811** (3-way) |
| `direction_shift_detection.py` | Binary segmentation changepoint detection + TF-IDF cosine distance text drift | 363/502 teachers with changepoints; 80 significant drift |
| `entity_resolution.py` | Name collision disambiguation + 7 data quality contradiction checks + fix SQL | 4 name collisions, 159 h_index contradictions, 49 phantom paper_count |
| `graph_embeddings.py` | Random-walk + TF-IDF + SVD graph embedding + Z-score centrality anomaly | 20 hub / bridge / influencer teachers identified |
| `cold_start_propagation.py` | 2-hop PageRank propagation for cold-start teachers | 41/64 cold-start teachers score-improved (max +62.1) |

Reports: `docs/eval/extensions/` (corresponding JSON + MD files).

## Testing

```bash
.venv\Scripts\pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest tests/ -v
```

17 test files, 121 tests, covering API, import engine, scoring, retrieval, mining, insights, AI, chat, data integrity, and contract.

## License

MIT

---

# 数据挖掘课程大作业：教师档案挖掘与个性化导师推荐

一个基于 Flask + SQLite 的导师推荐系统，面向学生群体，核心围绕**结构化检索、多维评分、网络洞察**三项能力，全部在一个本地服务内完成，不依赖外部网络。

## 快速开始

```bash
# 方式一：一键启动（自动建 venv、装依赖、在 :8765 上启动）
run.bat

# 方式二：手动
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
python run_pipeline.py          # 可选：一次性数据管道（关键词 → 聚类 → 主题 → 社区 → 评分）
.venv\Scripts\python launcher.py
```

打开 [http://127.0.0.1:8765](http://127.0.0.1:8765) 即可使用。`run.bat` 支持 `--no-browser` 和自定义端口。

## 功能总览

### 1. 结构化检索（BM25F + 主题混合）

| 项 | 说明 |
|---|---|
| 算法 | **BM25F** 多字段加权检索（方向 2.0、关键词 1.8、论文 1.6、课程 1.2、学院 1.0、姓名 0.9）+ **NMF 主题模型**（K=8）两路混合 |
| 参数 | BM25 k1=1.5, b=0.75；主题融合权重 0.35 |
| 索引 | **以教师为中心**：论文标题、课程名归入教师记录做多字段评分（不是独立索引） |
| 索引重建 | `mentor.db` mtime/size 变化时自动重建；`search_corpus` 用 `@lru_cache`，key 为 `(path, mtime, size)` |
| 中文处理 | 轻量分词：中文二元组（bigram）+ 英文/CJK 词元（不依赖 jieba） |
| 同义扩展 | 内置方向同义词表（~40+ 条），如 `CV` / `计算机视觉` / `视觉` 都命中同一概念 |
| 评估 | 10 条人工标注查询：BM25 NDCG@10 **0.733**，两路混合 **0.770** |
| 课程检索 | 对 `courses.course_name` 做 BM25 + 教师回退，支持 `?course_only=1` |

### 2. 多维评分

评分分两层计算。

**处理层**（`run_pipeline.py`，写入 `processing` 表，**不在 Flask 请求热路径**）：

| 步骤 | 方法 | 产出 |
|---|---|---|
| 关键词提取 | TF-IDF（sklearn）+ 领域词典 | `processing.keywords`（top 20） |
| 文本聚类 | KMeans（K=24），TF-IDF 向量 | `processing.cluster` |
| 主题建模 | NMF（K=8），教师文本 | `data/exports/topics.json` |
| 合作网络 | 论文合著（≥2 篇共同发表）→ `collab_edges.csv` | 729 节点 / 2,938 边 |
| 社区检测 | 合作图上的 Louvain | `processing.community` |
| 个性化 PageRank | NetworkX Personalized PageRank（alpha=0.85） | `processing.pagerank` |
| HITS | 同一合作图上的 HITS | `processing.hits_authority` / `hits_hub` |
| 教学得分 | 课程评分（0.6）+ 课程数（0.4），z-score 标准化 | `processing.teaching_score` |
| 综合评分 | 0.2×引用 + 0.15×H指数 + 0.35×论文 + 0.1×教学 + 0.2×合作 | `processing.score`（0-100） |

**API 层**（`app/mining.py`，每次请求从 `processing` 表读取，**不做重计算**）：

- `scores_map`：读 `processing` 表 → `combine_scores` → 返回 `{teacher_id: score}`
- `score_breakdown`：基于 `teachers` + `courses` 表计算四维分解
- `similar_pairs`：教师文本的 **TF-IDF + 余弦相似度**（每教师 top 8，≥0.6），结果缓存在 `data/exports/similar_pairs.json`（`mentor.db` 变化时重建）
- `association_rules`：教师关键词标签上的 **Apriori** 关联规则（support ≥0.05, confidence ≥0.6, lift ≥1.5）
- `anomalies`：H-index z-score（|z|>3）、教学覆盖度、研究方向稀疏度

### 3. 合作网络洞察

| 指标 | 方法 |
|---|---|
| 度 / 介数 / 聚集系数 | 合作图上的 NetworkX（729 节点 / 2,938 边，≥2 篇共同发表） |
| 个性化 PageRank | NetworkX Personalized PageRank（alpha=0.85），每教师独立得分 |
| HITS 权威 / 中心 | 同一图上的 HITS |
| 桥接边 | 介数 > 2× 中位数 且 边权重 ≥ 3 |
| Top-N | 每指标 Top 50，通过 `GET /api/network/*` 暴露 |

### 4. 导师推荐（可选重排序）

LightGBM LambdaMART 重排序器，**默认关闭**。设置页「启用 LTR」或 `?ltr=1` 开启。

| 项 | 说明 |
|---|---|
| 模型 | LightGBM LambdaMART（ranker），用伪标签（相关度评分作为 0-4 分档）训练 |
| 特征 | 18 维：7 档案（log 截断）+ 3 网络（pPR / HITS / 度）+ 8 检索（BM25 / 主题 / 字段命中数） |
| 训练 | `run_pipeline.py --ltr`，产物在 `data/exports/`（`lgbm_model.txt` / `.json` / `.npz` / `lgbm_features.json`） |
| 运行时 | `LTRCache` 启动加载（或按需）；top-60 候选重排序约 5-10 ms |
| 回退 | 无训练模型时自动回退两路混合排序 |

### 5. 课程检索

对 `courses.course_name` 做 BM25 + 教师回退。返回 `courses` / `teachers` / `suggestions`。支持 `?course_only=1`。

### 6. 学生偏好（可选）

学生在「我的偏好」面板可设置：

- **研究方向**：关键词匹配教师方向
- **H 指数 / 引用范围**：滑块筛选
- **职称**：下拉（教授 / 副教授 / 讲师）
- **导师状态**：勾选筛选
- **教学评分范围**：滑块筛选

所有偏好作为 API 查询参数生效，**不修改基础排序**。

### 7. 课程数据导入

`POST /api/import/courses` 批量导入课程数据。支持 JSON/Excel/CSV；自动字段映射（教师姓名 → ID）；dry-run 预览后确认提交。

### 8. AI 查询（可选）

`POST /api/ai/query` — LLM 驱动的自然语言导师查询。需在设置中配置 AI key。

### 9. 数据导入

- **批量导入**（`/workspace`）：Excel/CSV/JSON，规则清洗 + 校验 + 事务提交
- **AI 复核**（可选）：本地 Qwen / 在线模型补全与校验导入字段

### 10. 数据管道（`run_pipeline.py`）

一条命令跑完整管道：数据质量检查 → 关键词提取 → 文本聚类 → NMF 主题建模 → 合作网络 → 社区检测 → 评分计算 → LTR 模型训练（可选）。

```bash
python run_pipeline.py            # 完整管道
python run_pipeline.py --ltr      # + LTR 模型训练
```

### 11. 数据爬虫

`crawler/` 包含 7 个爬虫（院系目录、计算机学院、课程社区、Crossref、arXiv、OpenAlex、Google Scholar）。**全部默认关闭** — 核心系统不需要网络。

### 12. AI 助手

`assistant/` — RAG + LLM 导师助手。需配置 API key + 本地 Qwen 或在线模型。

## 数据总览

- `data/db/mentor.db`（~14.5 MB）
  - `teachers`：773 位教师（ID / 姓名 / 拼音 / 学院 / 职称 / 研究方向 / 导师状态 / H指数 / 引用数 / 论文数 / 荣誉 / 邮箱 / 主页 / 个人主页 / 学科）
  - `papers`：15,083 条（标题 / 作者 JSON / 年份 / 发表处 / 引用数）
  - `courses`：1,663 条（课程名 / 课程代码 / 评分 / 评分人数 / 评分分数 / 学期）
  - `processing`：teacher_id（PK）+ keywords / cluster / community / pagerank / hits_authority / hits_hub / score / teaching_score / teaching_count / teaching_imputed / score_v2 / score_coverage / score_parts / topic_primary / topic_label / topic_distribution

## 项目结构

```
├── app/                        # Flask 主服务
│  ├── app.py                   # 入口：创建 Flask 应用、注册路由
│  ├── api.py                   # 核心 REST API（搜索 / 详情 / 课程 / 网络 / 评分）
│  ├── services.py              # 数据访问层（SQLite、LRU 缓存）
│  ├── mining.py                # 评分 / 相似度 / 关联规则 / 异常检测
│  ├── retrieval.py             # BM25F 多字段加权检索
│  ├── insights.py              # 合作网络洞察（PageRank / HITS / 桥接）
│  ├── ai_api.py / ai_config.py # AI 设置持久化与接口
│  ├── ai_client.py             # LLM 客户端（本地 Qwen / OpenAI 兼容）
│  ├── ai_search.py             # AI 查询 → 结构化搜索
│  ├── ai_enrich.py             # AI 字段补全
│  ├── ai_store.py              # AI 存储（缓存）
│  ├── import_api.py            # 数据导入接口
│  ├── import_engine.py         # 导入引擎（解析 → 清洗 → 预览 → 提交）
│  ├── import_store.py          # 导入存储
│  ├── import_ai.py             # AI 复核
│  ├── config.py                # 集中配置（端口 / 路径 / 权重）
│  ├── db.py                    # SQLite 连接与 schema
│  ├── templates/               # 4 个 HTML 模板（index / workspace / settings / error）
│  └── static/
│     ├── css/                  # 10 个 CSS 文件（app-shell / style / tabs / workspace / AI / chat / hero / features / search）
│     └── js/                   # 17 个 JS 文件（app / tabs / workspace / insights / detail / i18n / AI / chat / palette / shortlist / progress / suggest / highlight / sort / echarts）
├── assistant/                  # AI 导师助手（10 个模块：RAG / NLU / LLM / tools / agent / answer / store / API）
├── crawler/                    # 7 个爬虫（目录 / 计算机 / 课程 / Crossref / arXiv / OpenAlex / Scholar）
├── data/
│  ├── db/mentor.db             # 核心数据库（~14.5 MB）
│  ├── db/backup/               # 16 个增量备份
│  ├── exports/                 # 22 个文件：scores / scores_v2 / score_breakdown / keywords / clusters / communities / similar_pairs / collab_edges.csv / collab_summary / topics.json / pinyin_index.json / association_rules / data_quality / integration_report / merge_report / restore_report / 导师信息补录模版 / 缺失信息.csv
│  ├── raw/                     # 爬虫缓存（crossref / arxiv / homepages，空目录）
│  ├── imports/                 # 5 个导入 JSON
│  ├── mining/lexicon.json      # 领域词典（关键词提取用）
│  └── ai/                      # AI 数据存储
├── docs/
│  ├── architecture.md / data_dictionary.md / deployment.md / development.md / api.md
│  ├── screenshots/             # 4 张截图
│  └── eval/
│     ├── queries.json           # 10 条标注查询
│     ├── results.md             # 检索评估结果
│     ├── extensions_report.md   # 课程扩展汇总报告
│     └── extensions/            # 28 个文件：各扩展的 JSON + MD + PNG
├── processing/                 # 9 个处理模块（keyword / cluster / topic / network / community / score / scoring / quality / topic_model）
├── scripts/                    # 8 个独立分析脚本
├── tests/                      # 17 个测试文件
├── mobile/                     # 移动端页面
├── mentor-selection-design/    # 设计文档
├── environment/environment.yml # Conda 环境
├── run.bat                     # 一键启动脚本
├── run_pipeline.py             # 数据管道入口
├── launcher.py                 # 启动器（venv → 装依赖 → 启动）
├── db.py                       # 根级 DB 初始化（管道用）
├── requirements.txt            # 生产依赖（12 个包）
├── requirements-dev.txt        # 开发依赖（pytest / lightgbm / shap / jieba / pypinyin）
├── pyproject.toml
└── Makefile
```

## REST API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/search?q=&page=` | BM25F + 主题混合搜索（支持 `ltr=1` / `course_only=1` / 偏好参数） |
| GET | `/api/teachers/<id>` | 教师详情（档案 / 论文 / 课程 / 相似 / 相关 / 网络） |
| GET | `/api/courses?q=&page=` | 课程搜索 |
| GET | `/api/network/summary` | 网络总览（节点 / 边 / 平均度） |
| GET | `/api/network/top?metric=&limit=` | 按指标 Top-N（degree / betweenness / pr / hits_authority / hits_hub / clustering） |
| GET | `/api/network/bridges` | 桥接边（介数 > 2× 中位数，权重 ≥ 3） |
| GET | `/api/scores` | 教师评分 `{id: score}` |
| GET | `/api/scores/breakdown` | 四维评分分解（引用 / H指数 / 论文 / 教学） |
| GET | `/api/similar` | 相似教师（TF-IDF 余弦，top 8，≥0.6） |
| GET | `/api/association` | 关联规则（Apriori） |
| GET | `/api/anomalies` | 异常检测（z-score） |
| GET | `/api/stats` | 数据统计（教师 / 论文 / 课程 / 评分数量） |
| GET | `/api/health` | 健康检查 |
| POST | `/api/ai/query` | AI 自然语言查询（需 key） |
| POST | `/api/import/courses` | 批量课程导入 |
| POST | `/api/import/teachers` | 批量教师导入（workspace） |
| POST | `/api/ai/config` | AI 设置保存 |

完整 API 参考：[`docs/api.md`](docs/api.md)。

## 课程知识点扩展

所有扩展均为 `scripts/` 下的独立脚本，**不修改原程序**。

### 扩展 1：LTR 学习排序重排（可选）

LightGBM LambdaMART 重排序器，作为基础排序管线的可选增强。默认关闭。详见上方 §4。

### 扩展 2：关联规则挖掘（Apriori）

在教师关键词标签上挖掘「方向 A → 方向 B」共现规则。
- 算法：**Apriori**（mlxtend），support ≥0.05，confidence ≥0.6，lift ≥1.5
- Top 12 条规则（按 lift）
- 报告：[`docs/eval/extensions/ext_ltr_report.md`](docs/eval/extensions/ext_ltr_report.md)

### 扩展 3：个性化 PageRank（PPR）

在合作网络上计算每教师的个性化 PageRank。
- 算法：**NetworkX Personalized PageRank**（alpha=0.85），每教师得分反映其在全局网络中的影响力
- 输出：`processing.pagerank` 列
- 报告：[`docs/eval/extensions/ext_ltr_report.md`](docs/eval/extensions/ext_ltr_report.md)（PPR 章节）

### 扩展 4：异常检测

基于 z-score 的异常检测。
- H-index 异常：log 变换后 |z| > 3
- 教学覆盖度：高评分但无课程记录的教师
- 研究方向稀疏度：方向字段为空或极短的教师
- 报告：[`docs/eval/extensions/ext_anomalies.json`](docs/eval/extensions/ext_anomalies.json)

### 扩展 5：网络中心性指标

合作图上的完整中心性分析。
- **度中心性**、**介数中心性**、**聚集系数**（NetworkX）
- **个性化 PageRank**（alpha=0.85）、**HITS**（authority / hub）
- **桥接边**：介数 > 2× 中位数 且 边权重 ≥ 3
- 每指标 Top-50，网络总览（729 节点 / 2,938 边 / 平均度 8.06）
- 报告：[`docs/eval/extensions/network_centrality_report.md`](docs/eval/extensions/network_centrality_report.md) + [图](docs/eval/extensions/network_centrality.png)

### 扩展 6：特征重要性 & 消融实验

- **特征重要性**：LightGBM 模型特征重要性（如有 LTR 模型），否则用评分分解的启发式重要性
- **消融实验**：逐一移除评分维度，测量 NDCG@10 下降幅度
- 报告：[`docs/eval/extensions/ext_ablation_results.json`](docs/eval/extensions/ext_ablation_results.json)

### 扩展 7：时间衰减 & 质量指标

- **时间衰减评分**：论文按 `exp(-λ × age)` 加权，λ=0.05（半衰期 ~14 年）
- **FWCI 类指标**：引用数 / 当年预期引用数（Field Weighted Citation Impact 近似）
- 报告：[`docs/eval/extensions/ext_time_decay_scores.json`](docs/eval/extensions/ext_time_decay_scores.json) + [`ext_fwci_scores.json`](docs/eval/extensions/ext_fwci_scores.json)

### 扩展 8：学生偏好画像

- **学生画像**：定义 5 种原型学生类型（CS 研究 / 教学导向 / 跨学科 / 早期职业 / 高影响力）
- 每种画像映射偏好参数（方向关键词、H 指数范围、职称、导师状态、教学评分）
- 在 10 条标注查询上评估
- 报告：[`docs/eval/extensions/ext_student_profiles_results.json`](docs/eval/extensions/ext_student_profiles_results.json)

### 扩展 9：SHAP 可解释性

- **SHAP**（TreeExplainer）在 LightGBM LTR 模型上
- 全局特征重要性（mean |SHAP|）
- 每教师本地解释（top 5 SHAP 值）
- 报告：[`docs/eval/extensions/shap_explainability_report.md`](docs/eval/extensions/shap_explainability_report.md) + [JSON](docs/eval/extensions/shap_explainability.json) + [图](docs/eval/extensions/shap_explainability.png)

### 扩展 10：PCA 可视化

- **PCA**（3 维）在四维评分分解 + 网络特征上
- 方差解释比
- 按学院着色，按 H 指数标注
- 报告：[`docs/eval/extensions/pca_visualization.json`](docs/eval/extensions/pca_visualization.json) + [图](docs/eval/extensions/pca_visualization.png)

### 数据挖掘课程扩展（v2.9）

5 项数据挖掘课程改进，全部在 `scripts/` 下，**不影响原程序**。

| 脚本 | 方法 | 关键结果 |
|---|---|---|
| `knowledge_graph_search.py` | 异构图（教师/主题/论文/课程）多跳 BFS 扩展 + BM25F/主题/KG 三路融合 | NDCG@10：0.733（BM25）→ **0.811**（3 路混合） |
| `direction_shift_detection.py` | 二分分割变点检测 + TF-IDF 余弦距离文本漂移 | 363/502 教师检测到产出变点；显著漂移 80 人 |
| `entity_resolution.py` | 重名教师消歧 + 7 类数据质量矛盾检测 + 修复 SQL | 4 组重名、159 人 h_index 矛盾、49 人 paper_count 虚高 |
| `graph_embeddings.py` | 随机游走 + TF-IDF + SVD 图嵌入 + Z-score 中心性异常 | 20 位枢纽/桥梁/影响力型教师 |
| `cold_start_propagation.py` | 冷启动教师合作者 2 步 PageRank 传播 | 64 位冷启动教师中 41 位评分提升（最大 +62.1） |

报告见 `docs/eval/extensions/` 下对应文件。

## 测试

```bash
.venv\Scripts\pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest tests/ -v
```

17 个测试文件，121 个测试，覆盖 API、导入引擎、评分、检索、挖掘、洞察、AI、聊天、数据完整性与契约。

## 许可

MIT
