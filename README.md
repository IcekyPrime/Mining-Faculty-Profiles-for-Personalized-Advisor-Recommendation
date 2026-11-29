# Mining Faculty Profiles for Personalized Advisor Recommendation

Advisor Finder is a course project for the Data Mining course. The project collects public teacher pages from five schools of Shanghai Jiao Tong University, processes the data with data mining methods, and provides a desktop app and an Android app for searching and comparing advisors.

<table>
<tr>
<td><img src="docs/system.png" width="620" alt="System architecture with data, processing, application, and AI assistant layers"></td>
<td>

The data layer collects teachers, papers, courses, and course reviews from school websites, the course review site, and public academic APIs, then writes them to SQLite.

The processing layer runs keyword extraction, similarity search, PageRank and HITS, Louvain community detection, K-means clustering, Apriori association rules, and the final score.

The application layer serves the data with Flask. The front end uses plain HTML, CSS, JavaScript, and ECharts. The desktop app opens a pywebview window. The mobile app uses an Android WebView and bundled offline data.

The AI assistant layer adds a chat drawer to both apps. The assistant plans the question, calls local search tools and public academic sources, then writes the answer. Local search uses a BM25 index for lexical RAG and a graph step over co-author and institute links for graph RAG.

</td>
</tr>
</table>

## Screenshots

Desktop app:

<table>
<tr>
<td><img src="docs/front.png" alt="Desktop home page"></td>
<td><img src="docs/result.png" alt="Desktop teacher page"></td>
</tr>
</table>

Mobile app:

<table>
<tr>
<td><img src="docs/mobile-home.png" width="260" alt="Mobile home page"></td>
<td><img src="docs/mobile-detail.png" width="260" alt="Mobile teacher page"></td>
</tr>
</table>

## Features

- Search teachers by name, pinyin, research direction, or keyword.
- Filter teachers by school.
- Sort by overall score, academic score, teaching score, or relevance.
- Teacher page with research directions, bio, score breakdown, contact, radar chart, collaboration network, similar advisors, courses, and papers.
- Click a research direction tag to open a related search.
- Light and dark themes, Chinese and English interface.
- AI assistant drawer on the desktop app and the mobile app. The assistant uses the local database first and can call public academic sources.
- The mobile app works offline. The AI service is optional.
- Structured retrieval with BM25F multi-field weighted search + NMF topic model fusion.
- Multi-dimensional scoring (citations / H-index / papers / teaching / collaboration).
- Collaboration network insights (PageRank / HITS / bridges / centrality).
- Optional LightGBM LambdaMART re-ranking (LTR).
- Data import workspace (bulk import + AI review).
- 12 course knowledge-point extensions (LTR / Apriori / PPR / anomaly detection / centrality / SHAP / PCA / KG search / direction shift / entity resolution / graph embeddings / cold-start propagation).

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

## Project Structure

```
Project/
├─ app/                        Application layer
│  ├─ app.py                   Flask routes
│  ├─ api.py                   Core REST API (search / detail / courses / network / scores)
│  ├─ services.py              Data access layer (SQLite, LRU cache)
│  ├─ mining.py                Scoring / similarity / association rules / anomaly detection
│  ├─ retrieval.py             BM25F multi-field weighted retrieval
│  ├─ insights.py              Collaboration network insights (PageRank / HITS / bridges)
│  ├─ ai_api.py / ai_config.py AI settings persistence and endpoints
│  ├─ ai_client.py             LLM client (local Qwen / OpenAI-compatible)
│  ├─ ai_search.py             AI query → structured search
│  ├─ ai_enrich.py             AI field supplementation
│  ├─ ai_store.py              AI store (cache)
│  ├─ import_api.py            Data import endpoints
│  ├─ import_engine.py         Import engine (parse → clean → preview → commit)
│  ├─ import_store.py          Import store
│  ├─ import_ai.py             AI review for imports
│  ├─ config.py                Centralized config (port / path / weights)
│  ├─ db.py                    SQLite connection and schema
│  ├─ templates/index.html     Page
│  └─ static/                  CSS, JavaScript, images
├─ assistant/                  AI assistant
│  ├─ agent.py                 Intent planning, tool calls, answer
│  ├─ api.py                   Chat endpoint and fallback
│  ├─ rag.py                   BM25 index and graph expansion
│  ├─ retrieval.py             Local teacher search
│  ├─ nlu.py                   Question parsing
│  ├─ answer.py                Rule-based answers
│  ├─ tools.py                 arXiv, Crossref, Acemap, official pages
│  ├─ llm.py                   OpenAI-compatible client
│  └─ store.py                 Chat history and settings path
├─ crawler/                    Data layer
│  ├─ config.py                Paths and rules
│  ├─ cs_crawler.py            School of Computer Science
│  ├─ college_crawler.py       Other four schools
│  ├─ faculty_crawler.py       Advisor filter
│  ├─ course_community.py      Course review site
│  ├─ scholar_client.py        Semantic Scholar
│  ├─ arxiv_client.py          arXiv author lists
│  ├─ crossref_client.py       Crossref author lists
│  └─ openalex_client.py       OpenAlex (legacy cache)
├─ processing/                 Processing layer
│  ├─ preprocess.py            Cleaning, pinyin index, co-author network
│  ├─ keyword_extract.py       jieba + TF-IDF
│  ├─ similarity_index.py      MinHash + LSH
│  ├─ ranking.py               PageRank + HITS
│  ├─ community.py             Louvain
│  ├─ clustering.py            K-means
│  ├─ association.py           Apriori
│  └─ score.py                 Overall score
├─ mobile/                     Mobile app
│  ├─ android/                 Android WebView project
│  ├─ tools/export_data.py     Export offline data
│  └─ build_apk.ps1            APK build script
├─ scripts/                    Utility scripts
│  ├─ fix_honors.py            One-time honor year repair
│  ├─ supplement_papers.py     Fill missing representative papers
│  ├─ knowledge_graph_search.py    KG multi-hop search + 3-way fusion
│  ├─ direction_shift_detection.py  Changepoint + text drift
│  ├─ entity_resolution.py           Name collision + quality checks
│  ├─ graph_embeddings.py              Node2Vec / random-walk embedding + anomaly
│  └─ cold_start_propagation.py        PageRank propagation for cold-start
├─ data/
│  ├─ db/mentor.db             SQLite database
│  └─ exports/                 Files used by the app
├─ docs/                       Screenshots, architecture, API docs, evaluation reports
├─ tests/                      17 test files, 121 tests
├─ db.py                       Database schema
├─ run_pipeline.py             Data layer entry
├─ launcher.py                 Desktop entry
├─ run.bat                     One-click launcher
└─ environment/environment.yml Python environment
```

`data/raw/` is the crawl cache. It is ignored by Git and is not needed after cloning.

## Environment

Python 3.11.

```powershell
conda create -n dm-mentor python=3.11 -y
conda activate dm-mentor
pip install flask pywebview requests beautifulsoup4 lxml jieba pypinyin numpy pandas scikit-learn networkx mlxtend
```

## Run the desktop app

The database and processing results are already in the repository.

```powershell
python launcher.py
```

For browser debugging:

```powershell
python app/app.py
```

Then open http://127.0.0.1:8765

## AI assistant

The assistant reads the question, calls local search tools, and then writes the answer. Teacher cards and source links come from the tool results.

Local search uses a BM25 index and a graph step. The index covers research directions, keywords, honors, bio, paper titles, courses, institute, and school. Honors and research directions have higher weight. The graph step adds teachers who are close to the top lexical results through co-author edges and the same institute.

The assistant can also call arXiv, Crossref, Acemap, and public university pages. It does not call OpenAlex.

The API settings are in the settings panel of both apps. The endpoint, model, and key are set by the user.

On Windows, the desktop settings and chat history are stored in `%LOCALAPPDATA%\JiaWoDao`, not in the repository. On other systems the folder is `~/.jiaowodao`. The mobile app stores its settings in the WebView local storage.

When no key is set, the desktop app uses the rule-based answer path.

## Rebuild the data

```powershell
python run_pipeline.py
python run_pipeline.py --limit 50
```

The course review site needs an account. Read it from environment variables and do not write it into the code.

```powershell
$env:COURSE_COMMUNITY_EMAIL = "your email"
$env:COURSE_COMMUNITY_PASSWORD = "your password"
```

Run the processing steps in this order:

```powershell
cd processing
python preprocess.py
python keyword_extract.py
python similarity_index.py
python ranking.py
python community.py
python clustering.py
python association.py
python score.py
```

## Build the desktop app

```powershell
pyinstaller --noconfirm --onefile --windowed --name 交我导 --icon app.ico `
  --add-data "app/templates;app/templates" `
  --add-data "app/static;app/static" `
  --add-data "data/db/mentor.db;data/db" `
  --add-data "data/exports/collab_edges.csv;data/exports" `
  --add-data "data/exports/similar_pairs.json;data/exports" `
  --add-data "data/exports/association_rules.json;data/exports" `
  launcher.py
```

The output is `dist/交我导.exe`.

If the app shows an SSL error at startup, add the DLLs from the conda environment:

```powershell
  --add-binary "$env:CONDA_PREFIX\Library\bin\libssl-3-x64.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\libcrypto-3-x64.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\ffi.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\liblzma.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\libexpat.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\libbz2.dll;."
```

## Mobile app

The mobile app reuses the desktop pages. The data is exported to `data.js` and loaded by the WebView without a network connection.

Set the Android SDK and JDK before the build:

```powershell
$env:ANDROID_SDK_ROOT = "path to your Android SDK"
$env:JAVA_HOME = "path to your JDK"
```

Export the data and build the APK:

```powershell
python mobile/tools/export_data.py
powershell -ExecutionPolicy Bypass -File mobile/build_apk.ps1
```

The output is `mobile/dist/jiaowodao-mobile.apk`.

The mobile app loads pages from `https://appassets.androidplatform.net/assets/www/`. The lookup order is assets, res/raw, then file://.

## Data and methods

Data sources:

- Public teacher pages of five schools of Shanghai Jiao Tong University.
- Public course reviews from the course review site.
- Papers and citations from Semantic Scholar and OpenAlex.
- Author lists from arXiv and Crossref.

Representative papers for teachers without paper records are filled by `scripts/supplement_papers.py`. The script reads the teacher name and research directions, searches OpenAlex, and keeps works where the author name matches, the author is affiliated with Shanghai Jiao Tong University, the field fits the school, and the title or topic matches the research directions. Crossref is used as a second source. Each record stores title, year, citation count, venue, DOI, and authors. The script also repairs two-digit years in older records.

The current database has 773 teachers, 15,083 papers, and 1,663 courses. Paper records exist for 721 teachers. The other 52 teachers have no matched paper.

| Module | Method | Course topic |
|---|---|---|
| preprocess.py | Pinyin index, author extraction, co-author network | Data cleaning and integration |
| keyword_extract.py | jieba tokenizer + TF-IDF | Text feature extraction |
| similarity_index.py | Shingling + MinHash + LSH | Similar item search |
| ranking.py | PageRank + HITS | Link analysis |
| community.py | Louvain | Community detection |
| clustering.py | K-means | Clustering |
| association.py | Apriori | Association rules |
| score.py | Weighted normalization | Overall score |

Processing results:

- Keywords for 773 teachers.
- 103 similar advisor pairs.
- Co-author network with 2,938 edges and 729 teachers.
- 20 Louvain communities, modularity 0.678.
- 8 K-means topic clusters.
- 11 association rules.
- Overall score for 773 teachers.

## Overall score

```
score = (0.10 * papers + 0.20 * citations + 0.35 * honors + 0.25 * teaching) * 100
```

Each term uses 5% to 95% quantile normalization over the whole database:

```
norm(x) = clip((x - P5) / (P95 - P5), 0, 1)
```

| Term | Weight | Input |
|---|---|---|
| Papers | 0.10 | Number of papers |
| Citations | 0.20 | Total citations |
| Honors | 0.35 | Weighted talent titles plus a title baseline |
| Teaching | 0.25 | Course rating weighted by number of ratings |

498 teachers have course ratings. The average is 3.616. The other 275 teachers use this average in the score, while their teaching score still shows 0 and the teaching part of the breakdown is shown in red.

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

## Known issues

- Research directions are missing for 1 teacher, and bio is missing for 14 teachers.
- Institute is missing for 163 teachers, and a personal homepage is missing for 216 teachers.
- Citation count is missing for 23 teachers, paper count for 22, and h-index for 5.
- The cross-school co-author network matches authors by name. Authors with the same name may not be separated.
- Some teacher pages do not list award years. Honors keep only the years that the page confirms.
- 52 teachers still have no paper record after the supplement.

## Notes

The data comes from public web pages and public academic APIs and is used for course learning only. Keep the request rate low when crawling.

The repository contains public faculty profile data, including names and public contact emails from official pages. It does not contain account passwords, cookies, API keys, or access tokens. API keys are entered by the user at runtime and stored outside the repository. The release page provides the packaged desktop app and mobile app.

## License

MIT

---

# 面向个性化导师推荐的教师画像挖掘

交我导是数据挖掘课程的大作业。项目采集上海交通大学五个学院的公开教师页面，用数据挖掘方法处理数据，并提供桌面端和安卓端应用，用于检索和比较导师。

<table>
<tr>
<td><img src="docs/system.png" width="620" alt="包含数据层、处理层、应用层和 AI 助手层的系统架构"></td>
<td>

数据层从学院官网、选课社区和公开学术接口采集教师、论文、课程与评价数据，写入 SQLite。

处理层完成关键词抽取、相似检索、PageRank 与 HITS、Louvain 社区发现、K-means 聚类、Apriori 关联规则和综合评分。

应用层用 Flask 提供接口。前端使用原生 HTML、CSS、JavaScript 和 ECharts。桌面端由 pywebview 打开窗口。手机端使用 Android WebView 和随包离线数据。

AI 助手层在两个应用中提供对话抽屉。助手先规划问题，调用本地检索工具和公开学术来源，再组织回答。本地检索使用 BM25 索引完成词法 RAG，并通过合作者和研究所关系完成图 RAG。

</td>
</tr>
</table>

## 程序截图

桌面端：

<table>
<tr>
<td><img src="docs/front.png" alt="桌面端首页"></td>
<td><img src="docs/result.png" alt="桌面端教师页"></td>
</tr>
</table>

手机端：

<table>
<tr>
<td><img src="docs/mobile-home.png" width="260" alt="手机端首页"></td>
<td><img src="docs/mobile-detail.png" width="260" alt="手机端教师页"></td>
</tr>
</table>

## 功能

- 按姓名、拼音、研究方向或关键词检索教师。
- 按学院筛选教师。
- 按综合评分、学术能力、教学口碑或相关度排序。
- 教师页包含研究方向、简介、评分构成、联系方式、能力雷达图、合作网络、相似导师、课程和论文。
- 点击研究方向标签可以打开相关检索。
- 支持浅色和深色主题，支持中文和英文界面。
- 桌面端和手机端都有 AI 助手抽屉。助手先使用本地数据库，也可以调用公开学术来源。
- 手机端可以离线使用。AI 服务为可选项。
- 结构化检索（BM25F 多字段加权 + NMF 主题模型融合）。
- 多维评分（引用 / H 指数 / 论文 / 教学 / 合作）。
- 合作网络洞察（PageRank / HITS / 桥接边 / 中心性）。
- 可选 LightGBM LambdaMART 重排序（LTR）。
- 数据导入工作台（批量导入 + AI 复核）。
- 12 个课程知识点扩展（LTR / Apriori / PPR / 异常检测 / 中心性 / SHAP / PCA / KG 搜索 / 方向漂移 / 实体消歧 / 图嵌入 / 冷启动传播）。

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

## 项目结构

```
Project/
├─ app/                        应用层
│  ├─ app.py                   Flask 接口
│  ├─ api.py                   核心 REST API（搜索 / 详情 / 课程 / 网络 / 评分）
│  ├─ services.py              数据访问层（SQLite、LRU 缓存）
│  ├─ mining.py                评分 / 相似度 / 关联规则 / 异常检测
│  ├─ retrieval.py             BM25F 多字段加权检索
│  ├─ insights.py              合作网络洞察（PageRank / HITS / 桥接）
│  ├─ ai_api.py / ai_config.py AI 设置持久化与接口
│  ├─ ai_client.py             LLM 客户端（本地 Qwen / OpenAI 兼容）
│  ├─ ai_search.py             AI 查询 → 结构化搜索
│  ├─ ai_enrich.py             AI 字段补全
│  ├─ ai_store.py              AI 存储（缓存）
│  ├─ import_api.py            数据导入接口
│  ├─ import_engine.py         导入引擎（解析 → 清洗 → 预览 → 提交）
│  ├─ import_store.py          导入存储
│  ├─ import_ai.py             AI 复核
│  ├─ config.py                集中配置（端口 / 路径 / 权重）
│  ├─ db.py                    SQLite 连接与 schema
│  ├─ templates/index.html     页面
│  └─ static/                  样式、脚本、图片
├─ assistant/                  AI 助手
│  ├─ agent.py                 意图规划、工具调用、回答
│  ├─ api.py                   对话接口与兜底
│  ├─ rag.py                   BM25 索引与图扩展
│  ├─ retrieval.py             本地教师检索
│  ├─ nlu.py                   问题解析
│  ├─ answer.py                规则回答
│  ├─ tools.py                 arXiv、Crossref、Acemap、官网
│  ├─ llm.py                   OpenAI 兼容客户端
│  └─ store.py                 对话记录与设置路径
├─ crawler/                    数据层
│  ├─ config.py                路径与规则
│  ├─ cs_crawler.py            计算机学院
│  ├─ college_crawler.py       其余四个学院
│  ├─ faculty_crawler.py       导师筛选
│  ├─ course_community.py      选课社区
│  ├─ scholar_client.py        Semantic Scholar
│  ├─ arxiv_client.py          arXiv 作者列表
│  ├─ crossref_client.py       Crossref 作者列表
│  └─ openalex_client.py       OpenAlex（旧缓存）
├─ processing/                 处理层
│  ├─ preprocess.py            清洗、拼音索引、合作网络
│  ├─ keyword_extract.py       jieba + TF-IDF
│  ├─ similarity_index.py      MinHash + LSH
│  ├─ ranking.py               PageRank + HITS
│  ├─ community.py             Louvain
│  ├─ clustering.py            K-means
│  ├─ association.py           Apriori
│  └─ score.py                 综合评分
├─ mobile/                     手机端
│  ├─ android/                 Android WebView 工程
│  ├─ tools/export_data.py     导出离线数据
│  └─ build_apk.ps1            APK 构建脚本
├─ scripts/                    工具脚本
│  ├─ fix_honors.py            一次性荣誉年份修复
│  ├─ supplement_papers.py     补充缺失的代表论文
│  ├─ knowledge_graph_search.py    KG 多跳搜索 + 三路融合
│  ├─ direction_shift_detection.py  变点检测 + 文本漂移
│  ├─ entity_resolution.py           重名消歧 + 质量检查
│  ├─ graph_embeddings.py              Node2Vec / 随机游走嵌入 + 异常
│  └─ cold_start_propagation.py        冷启动教师 PageRank 传播
├─ data/
│  ├─ db/mentor.db             SQLite 数据库
│  └─ exports/                 应用需要的导出文件
├─ docs/                       截图、架构图、API 文档、评估报告
├─ tests/                      17 个测试文件，121 个测试
├─ db.py                       数据库表结构
├─ run_pipeline.py             数据层入口
├─ launcher.py                 桌面端入口
├─ run.bat                     一键启动脚本
└─ environment/environment.yml Python 环境
```

`data/raw/` 是爬取缓存，已被 Git 忽略，克隆后不需要保留。

## 环境

Python 3.11。

```powershell
conda create -n dm-mentor python=3.11 -y
conda activate dm-mentor
pip install flask pywebview requests beautifulsoup4 lxml jieba pypinyin numpy pandas scikit-learn networkx mlxtend
```

## 运行桌面端

数据库和处理结果已经放在仓库中。

```powershell
python launcher.py
```

浏览器调试：

```powershell
python app/app.py
```

然后打开 http://127.0.0.1:8765

## AI 助手

助手先读取问题，调用本地检索工具，然后组织回答。教师卡片和来源链接来自工具结果。

本地检索使用 BM25 索引和图扩展。索引覆盖研究方向、关键词、荣誉、简介、论文标题、课程、研究所和学院。荣誉和研究方向的权重较高。图扩展通过合作边和同研究所关系，把与词法检索前几名接近的教师加入结果。

助手也可以调用 arXiv、Crossref、Acemap 和公开高校页面。助手不调用 OpenAlex。

两个应用都可以在设置面板填写 API 端点、模型和密钥。密钥由用户自己填写。

在 Windows 上，桌面端设置和对话记录保存在 `%LOCALAPPDATA%\JiaWoDao`，不写入仓库。其他系统使用 `~/.jiaowodao`。手机端设置保存在 WebView 的本地存储中。

没有配置密钥时，桌面端使用规则回答。

## 重新采集和处理数据

```powershell
python run_pipeline.py
python run_pipeline.py --limit 50
```

选课社区需要账号。账号从环境变量读取，不要写进代码。

```powershell
$env:COURSE_COMMUNITY_EMAIL = "你的邮箱"
$env:COURSE_COMMUNITY_PASSWORD = "你的密码"
```

处理层按以下顺序运行：

```powershell
cd processing
python preprocess.py
python keyword_extract.py
python similarity_index.py
python ranking.py
python community.py
python clustering.py
python association.py
python score.py
```

## 打包桌面端

```powershell
pyinstaller --noconfirm --onefile --windowed --name 交我导 --icon app.ico `
  --add-data "app/templates;app/templates" `
  --add-data "app/static;app/static" `
  --add-data "data/db/mentor.db;data/db" `
  --add-data "data/exports/collab_edges.csv;data/exports" `
  --add-data "data/exports/similar_pairs.json;data/exports" `
  --add-data "data/exports/association_rules.json;data/exports" `
  launcher.py
```

生成文件为 `dist/交我导.exe`。

如果启动时出现 ssl 相关错误，在命令中追加运行环境里的 DLL：

```powershell
  --add-binary "$env:CONDA_PREFIX\Library\bin\libssl-3-x64.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\libcrypto-3-x64.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\ffi.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\liblzma.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\libexpat.dll;." `
  --add-binary "$env:CONDA_PREFIX\Library\bin\libbz2.dll;."
```

## 手机端

手机端复用桌面端页面。数据导出到 `data.js` 后由 WebView 离线加载，不需要网络。

构建前设置 Android SDK 和 JDK：

```powershell
$env:ANDROID_SDK_ROOT = "你的 Android SDK 路径"
$env:JAVA_HOME = "你的 JDK 路径"
```

导出数据并构建 APK：

```powershell
python mobile/tools/export_data.py
powershell -ExecutionPolicy Bypass -File mobile/build_apk.ps1
```

生成文件为 `mobile/dist/jiaowodao-mobile.apk`。

手机端从 `https://appassets.androidplatform.net/assets/www/` 加载页面。读取顺序为 assets、res/raw、file://。

## 数据和算法

数据来源：

- 上海交通大学五个学院的公开教师主页。
- 选课社区的公开课程评价。
- Semantic Scholar 和 OpenAlex 的论文与引用数据。
- arXiv 和 Crossref 的作者列表。

没有论文记录的教师由 `scripts/supplement_papers.py` 补充代表论文。脚本读取教师姓名和研究方向，检索 OpenAlex，保留作者姓名一致、作者单位为上海交通大学、学科属于所在学院、标题或主题与研究方向相符的论文。Crossref 作为第二个来源。每条记录保存标题、年份、引用次数、发表场所、DOI 和作者。脚本同时修复旧记录中的两位年份。

当前数据库包含 773 位教师、15,083 篇论文、1,663 门课程。721 位教师有论文记录，其余 52 位教师没有匹配到论文。

| 模块 | 方法 | 课程知识点 |
|---|---|---|
| preprocess.py | 拼音索引、作者抽取、合作网络 | 数据清洗与集成 |
| keyword_extract.py | jieba 分词 + TF-IDF | 文本特征抽取 |
| similarity_index.py | Shingling + MinHash + LSH | 相似项检索 |
| ranking.py | PageRank + HITS | 链接分析 |
| community.py | Louvain | 社区发现 |
| clustering.py | K-means | 聚类 |
| association.py | Apriori | 关联规则 |
| score.py | 多指标加权归一化 | 综合评分 |

处理结果：

- 关键词抽取覆盖 773 人。
- 相似导师 103 对。
- 合作网络 2,938 条边、729 位教师。
- Louvain 20 个社区，模块度 0.678。
- K-means 8 个主题簇。
- 关联规则 11 条。
- 综合评分覆盖 773 人。

## 综合评分

```
score = (0.10 * 论文 + 0.20 * 引用 + 0.35 * 荣誉 + 0.25 * 教学) * 100
```

每项使用全库 5% 到 95% 分位归一化：

```
norm(x) = clip((x - P5) / (P95 - P5), 0, 1)
```

| 指标 | 权重 | 说明 |
|---|---|---|
| 论文 | 0.10 | 教师论文数 |
| 引用 | 0.20 | 教师总引用 |
| 荣誉 | 0.35 | 人才称号加权和，加职称基准 |
| 教学 | 0.25 | 课程评分按评分人数加权 |

498 位教师有课程评分，平均分为 3.616。其余 275 位教师用这个平均分参与评分计算，教学评分仍显示 0，评分构成中的教学贡献用红色显示。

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

## 已知问题

- 研究方向缺 1 人，简介缺 14 人。
- 研究所缺 163 人，个人主页缺 216 人。
- 引用量缺 23 人，论文数缺 22 人，h 指数缺 5 人。
- 跨学院合作网络依赖作者姓名匹配，同名作者可能无法区分。
- 部分教师主页没有公开的获奖年份，荣誉只保留页面能确认的年份。
- 补充后仍有 52 位教师没有论文记录。

## 说明

项目数据来自公开网页和公开学术接口，只用于课程学习。爬取时请控制请求频率。

仓库包含公开教师资料，包括教师姓名和官网公开的联系邮箱。仓库不包含账号密码、cookie、API 密钥或访问令牌。API 密钥由用户在运行时填写，保存在仓库之外。Release 页面提供打包好的桌面端和手机端程序。

## 许可

MIT
