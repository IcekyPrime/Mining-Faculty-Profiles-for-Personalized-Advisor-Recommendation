# -*- coding: utf-8 -*-
"""知识图谱构建 + 多跳扩展 + 增强检索。

方法：
1. 从 SQLite（teachers / papers / courses）和 topics.json 构建异构图：
   - 节点类型：教师、研究主题、论文
   - 边类型：合作（collab_edges.csv）、研究（方向/主题）、发表（论文）、教学（课程）
2. 基于查询词做「实体识别 + 多跳邻居扩展」：
   - 查询 → 分词 → 匹配教师/主题/关键词实体
   - 从实体出发做 1~2 跳 BFS，收集邻居实体
   - 邻居实体对候选教师做加权打分
3. 将 KG 扩展分数与 BM25F + 主题模型分数融合，评估 NDCG@10 对比

数据规模：773 教师、15,083 论文、1,663 课程、8 主题、729 合作节点 / 2938 边。
输出到 docs/eval/extensions/，不修改任何原有文件。

运行方式（项目根目录）：
    python scripts/knowledge_graph_search.py
"""
from __future__ import annotations

import json
import math
import sqlite3
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

DB_PATH = ROOT / "data" / "db" / "mentor.db"
COLLAB_CSV = ROOT / "data" / "exports" / "collab_edges.csv"
TOPICS_JSON = ROOT / "data" / "exports" / "topics.json"
QUERIES_JSON = ROOT / "docs" / "eval" / "queries.json"
OUT_DIR = ROOT / "docs" / "eval" / "extensions"

# ── 导入项目模块 ──────────────────────────────────────────────────────────
from app.mining import combine_scores, normalize_scores, terms as mining_terms  # noqa: E402
from app.retrieval import build_index  # noqa: E402
from app.services import search_corpus  # noqa: E402


# ── 数据加载 ──────────────────────────────────────────────────────────────
def load_all() -> dict:
    """一次性加载所有数据源。"""
    print("加载数据...")
    t0 = time.time()

    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    teachers = [dict(r) for r in conn.execute("SELECT * FROM teachers")]
    papers = [dict(r) for r in conn.execute(
        "SELECT id, teacher_id, title, year, citation_count FROM papers"
    )]
    courses = [dict(r) for r in conn.execute(
        "SELECT id, teacher_id, course_name, rating_avg, rating_count FROM courses"
    )]
    conn.close()

    collab = []
    with open(COLLAB_CSV, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("src,"):
                continue
            parts = line.split(",")
            if len(parts) >= 3:
                collab.append((int(parts[0]), int(parts[1]), int(parts[2])))

    with open(TOPICS_JSON, encoding="utf-8") as f:
        topics = json.load(f)

    # 构建教师索引
    teacher_by_id = {t["id"]: t for t in teachers}

    # 教师主题映射（topics.json 的 doc_topics key 是 string）
    teacher_topics: dict[int, dict[int, float]] = defaultdict(dict)
    for tid_str, items in (topics.get("doc_topics") or {}).items():
        try:
            tid = int(tid_str)
        except (TypeError, ValueError):
            continue
        for item in items:
            topic_id = int(item.get("id", 0))
            weight = float(item.get("weight", 0))
            if weight >= 0.01:
                teacher_topics[tid][topic_id] = weight

    # 论文按教师分组
    papers_by_teacher: dict[int, list[dict]] = defaultdict(list)
    for p in papers:
        papers_by_teacher[p["teacher_id"]].append(p)

    # 课程按教师分组
    courses_by_teacher: dict[int, list[dict]] = defaultdict(list)
    for c in courses:
        courses_by_teacher[c["teacher_id"]].append(c)

    # 合作网络（无向）
    collab_adj: dict[int, dict[int, int]] = defaultdict(dict)
    for src, dst, w in collab:
        collab_adj[src][dst] = collab_adj[src].get(dst, 0) + w
        collab_adj[dst][src] = collab_adj[dst].get(src, 0) + w

    print(f"  {len(teachers)} 教师, {len(papers)} 论文, {len(courses)} 课程, "
          f"{len(collab)} 合作边, {topics.get('k', 0)} 主题")
    print(f"  加载耗时 {time.time() - t0:.1f}s")

    return {
        "teachers": teachers,
        "teacher_by_id": teacher_by_id,
        "papers": papers,
        "papers_by_teacher": papers_by_teacher,
        "courses": courses,
        "courses_by_teacher": courses_by_teacher,
        "collab": collab,
        "collab_adj": collab_adj,
        "topics": topics,
        "teacher_topics": teacher_topics,
    }


# ── 知识图谱构建 ──────────────────────────────────────────────────────────
class KnowledgeGraph:
    """轻量异构图：教师 ↔ 主题 ↔ 论文 ↔ 课程 + 合作边。

    节点：
    - ("teacher", id) → 教师
    - ("topic", id)   → 研究主题
    - ("paper", id)   → 论文
    - ("course", id)  → 课程

    边（含权重）：
    - (teacher, teacher) 合作
    - (teacher, topic)   研究
    - (teacher, paper)   发表
    - (teacher, course)  教学
    """

    def __init__(self, data: dict):
        self._data = data
        self.edges: dict[tuple, dict[tuple, float]] = defaultdict(dict)
        self._build()

    def _add_edge(self, a: tuple, b: tuple, weight: float):
        self.edges[a][b] = self.edges[a].get(b, 0) + weight
        self.edges[b][a] = self.edges[b].get(a, 0) + weight

    def _build(self):
        d = self._data
        t0 = time.time()

        # 1. 合作边
        for src, dst, w in d["collab"]:
            if src in d["teacher_by_id"] and dst in d["teacher_by_id"]:
                self._add_edge(("teacher", src), ("teacher", dst), float(w))

        # 2. 教师-主题边（主题分布权重）
        for tid, topic_map in d["teacher_topics"].items():
            for topic_id, weight in topic_map.items():
                self._add_edge(("teacher", tid), ("topic", topic_id), weight)

        # 3. 教师-论文边
        for p in d["papers"]:
            if p["citation_count"] is not None:
                w = 1.0 + math.log1p(max(0, p["citation_count"]))
            else:
                w = 1.0
            self._add_edge(("teacher", p["teacher_id"]), ("paper", p["id"]), w)

        # 4. 教师-课程边
        for c in d["courses"]:
            rating = c["rating_avg"] or 0
            count = c["rating_count"] or 0
            w = 1.0 + min(rating, 5) * 0.2 + math.log1p(count) * 0.1
            self._add_edge(("teacher", c["teacher_id"]), ("course", c["id"]), w)

        print(f"  KG 构建完成：{len(self.edges)} 节点, 耗时 {time.time() - t0:.1f}s")

    def neighbors(self, node: tuple) -> dict[tuple, float]:
        """返回节点的邻居及权重。"""
        return dict(self.edges.get(node, {}))

    def multi_hop(self, start_nodes: list[tuple], max_hops: int = 2,
                  decay: float = 0.5) -> dict[tuple, float]:
        """最短跳数 BFS；路径权重逐边累乘，并逐跳乘以 decay。"""
        distance = {node: 0 for node in start_nodes}
        frontier = {node: 1.0 for node in start_nodes}
        result: dict[tuple, float] = defaultdict(float)
        for hop in range(1, max_hops + 1):
            next_frontier: dict[tuple, float] = defaultdict(float)
            for node, path_weight in frontier.items():
                for neighbor, edge_weight in self.neighbors(node).items():
                    if neighbor in distance:
                        continue
                    next_frontier[neighbor] += path_weight * edge_weight * decay
            for neighbor, weight in next_frontier.items():
                distance[neighbor] = hop
                result[neighbor] += weight
            frontier = dict(next_frontier)
            if not frontier:
                break
        return dict(result)


# ── 查询实体识别 ──────────────────────────────────────────────────────────
def identify_query_entities(query: str, data: dict,
                            kg: KnowledgeGraph) -> dict:
    """从查询中识别实体：匹配的教师、主题、关键词。

    返回:
    {
        "query": str,
        "tokens": [str],
        "teacher_ids": {tid: score},
        "topic_ids": {topic_id: score},
        "matched_terms": {term: score},
    }
    """
    tokens = mining_terms(query)
    query_lower = query.lower()

    teacher_scores: dict[int, float] = defaultdict(float)
    topic_scores: dict[int, float] = defaultdict(float)
    matched_terms: dict[str, float] = {}

    # 匹配教师（通过 research_directions / keywords / name）
    for t in data["teachers"]:
        directions = (t.get("research_directions") or "").lower()
        keywords = " ".join(str(k) for k in (t.get("keywords") or [])).lower()
        name = (t.get("name") or "").lower()

        score = 0.0
        for tok in tokens:
            if tok in name:
                score += 4.0
            elif tok in directions:
                score += 2.0
            elif tok in keywords:
                score += 1.5
            else:
                # 子串匹配（bigram）
                for seg in query_lower:
                    pass
                if len(tok) >= 2 and tok in (directions + " " + keywords):
                    score += 0.5

        if score > 0:
            teacher_scores[t["id"]] = round(score, 2)

    # 匹配主题（通过主题词）
    topics = data["topics"]
    for topic in topics.get("topics", []):
        score = 0.0
        for term_item in topic.get("terms", []):
            term = term_item["term"]
            weight = term_item["weight"]
            if term in query_lower:
                score += weight * 2.0
            else:
                # 分词匹配
                term_tokens = mining_terms(term)
                overlap = set(term_tokens) & set(tokens)
                if overlap:
                    score += weight * len(overlap) / max(len(term_tokens), 1)
        if score > 0:
            topic_scores[int(topic["id"])] = round(score, 2)

    # 记录匹配到的术语
    all_terms = set()
    for topic in topics.get("topics", []):
        for term_item in topic.get("terms", []):
            term = term_item["term"]
            if term in query_lower or (set(mining_terms(term)) & set(tokens)):
                matched_terms[term] = term_item["weight"]

    return {
        "query": query,
        "tokens": tokens,
        "teacher_ids": dict(teacher_scores),
        "topic_ids": dict(topic_scores),
        "matched_terms": matched_terms,
    }


# ── KG 增强打分 ──────────────────────────────────────────────────────────
def kg_expand_score(entities: dict, kg: KnowledgeGraph,
                    max_hops: int = 2, decay: float = 0.5) -> dict[int, float]:
    """从识别的实体做多跳扩展，给候选教师打分。

    打分逻辑：
    - 直接匹配的教师在扩展前已有一个基础分
    - 1 跳邻居（同主题 / 合作 / 同论文）加分
    - 2 跳邻居（同主题的教师的合作者）再加分，按 decay 衰减
    """
    start_nodes = []
    # 教师节点
    for tid in entities["teacher_ids"]:
        start_nodes.append(("teacher", tid))
    # 主题节点
    for topic_id in entities["topic_ids"]:
        start_nodes.append(("topic", topic_id))

    if not start_nodes:
        return {}

    expanded = kg.multi_hop(start_nodes, max_hops=max_hops, decay=decay)

    # 把扩展到的教师节点聚合
    teacher_scores: dict[int, float] = defaultdict(float)
    for node, weight in expanded.items():
        if node[0] == "teacher":
            teacher_scores[node[1]] += weight

    # 直接匹配的教师额外加分（保证精确匹配排前）
    for tid, score in entities["teacher_ids"].items():
        teacher_scores[tid] += score * 2.0

    return {tid: round(s, 4) for tid, s in teacher_scores.items() if s > 0}


# ── 混合融合 ─────────────────────────────────────────────────────────────
def hybrid_score(bm25_scores: dict, topic_scores_map: dict,
                 kg_scores: dict,
                 topic_weight: float = 0.3,
                 kg_weight: float = 0.2) -> dict[int, float]:
    """三路融合：BM25F + 主题 + KG 扩展。

    融合策略：
    1. 以 BM25F 召回集为基底（避免 KG 把完全无关的教师拉入）
    2. KG 分数和主题分数在 BM25 召回集内归一化后加权
    3. 如果 BM25 召回为空（查询太特殊），退化为 KG 分数
    """
    base = {int(k): float(v) for k, v in (bm25_scores or {}).items() if v > 0}
    if not base:
        # 退化为 KG 分数
        return {int(k): round(v, 6) for k, v in (kg_scores or {}).items()}

    base_norm = normalize_scores(base)
    topic_norm = normalize_scores({
        int(k): float(v)
        for k, v in (topic_scores_map or {}).items()
        if k in base and v > 0
    })
    kg_norm = normalize_scores({
        int(k): float(v)
        for k, v in (kg_scores or {}).items()
        if k in base and v > 0
    })

    result = {}
    for tid, v in base_norm.items():
        result[tid] = round(
            (1.0 - topic_weight - kg_weight) * v
            + topic_weight * topic_norm.get(tid, 0.0)
            + kg_weight * kg_norm.get(tid, 0.0),
            6,
        )
    return result


# ── 评估 ─────────────────────────────────────────────────────────────────
def evaluate(ranked_ids: list[int], relevant: set[int], k: int = 10) -> dict:
    """计算 NDCG@k、MAP@k、HitRate@k、P@5。"""
    import math as _math

    def dcg(gains):
        return sum((2 ** g - 1) / _math.log2(i + 2) for i, g in enumerate(gains[:k]))

    gains = [1 if tid in relevant else 0 for tid in ranked_ids[:k]]
    ideal = [1] * min(len(relevant), k)
    ndcg = dcg(gains) / dcg(ideal) if ideal else 0.0

    hits = 0
    precision_sum = 0.0
    for i, tid in enumerate(ranked_ids[:k], start=1):
        if tid in relevant:
            hits += 1
            precision_sum += hits / i
    ap = precision_sum / min(len(relevant), k) if relevant else 0.0
    hr = 1.0 if hits else 0.0
    p5 = sum(1 for tid in ranked_ids[:5] if tid in relevant) / 5.0
    return {"ndcg10": ndcg, "map10": ap, "hr10": hr, "p5": p5}


def rank_by_scores(scores: dict[int, float], all_ids: set[int]) -> list[int]:
    """按分数降序排列；无分数的教师排在末尾（按 id 稳定排序）。"""
    scored = [(scores.get(tid, 0.0), tid) for tid in all_ids]
    scored.sort(key=lambda x: (-x[0], x[1]))
    return [tid for _, tid in scored]


# ── 主流程 ───────────────────────────────────────────────────────────────
def main():
    print("=" * 60)
    print("知识图谱增强检索")
    print("=" * 60)

    # 1. 加载数据
    data = load_all()
    all_tids = set(data["teacher_by_id"].keys())

    # 2. 构建知识图谱
    print("\n构建知识图谱...")
    kg = KnowledgeGraph(data)

    # 3. 构建 BM25F 索引
    print("\n构建 BM25F 索引...")
    import os
    stat = DB_PATH.stat()
    records = list(search_corpus((str(DB_PATH), stat.st_mtime_ns, stat.st_size)))
    bm25 = build_index(records)
    print(f"  BM25F 索引完成，{bm25.n} 条记录")

    # 4. 加载主题
    topics_payload = data["topics"]

    # 5. 加载评估查询
    queries_payload = json.loads(QUERIES_JSON.read_text(encoding="utf-8"))
    queries = queries_payload["queries"]
    print(f"\n评估查询：{len(queries)} 条")

    # 6. 逐查询评估
    rows = []
    for q in queries:
        query = q["query"]
        relevant = set(q["relevant"])

        # 6a. BM25F
        bm25_scores = bm25.scores(query)

        # 6b. 主题分数
        from app.mining import topic_scores as ts_func
        topic_map = ts_func(topics_payload, query)

        # 6c. KG 实体识别 + 多跳扩展
        entities = identify_query_entities(query, data, kg)
        kg_scores = kg_expand_score(entities, kg, max_hops=2, decay=0.5)

        # 6d. 各路排名
        bm25_ranked = rank_by_scores(bm25_scores, all_tids)
        topic_ranked = rank_by_scores(topic_map, all_tids)
        kg_ranked = rank_by_scores(kg_scores, all_tids)

        # 6e. 融合
        hybrid_2 = hybrid_score(bm25_scores, topic_map, {}, kg_weight=0.0)  # 原 2 路
        hybrid_3 = hybrid_score(bm25_scores, topic_map, kg_scores,
                                topic_weight=0.3, kg_weight=0.2)  # 3 路

        bm25_ranked_2 = rank_by_scores(hybrid_2, all_tids)
        hybrid_3_ranked = rank_by_scores(hybrid_3, all_tids)

        metrics = {
            "bm25": evaluate(bm25_ranked, relevant),
            "topic": evaluate(topic_ranked, relevant),
            "kg": evaluate(kg_ranked, relevant),
            "hybrid_2": evaluate(bm25_ranked_2, relevant),
            "hybrid_3": evaluate(hybrid_3_ranked, relevant),
        }

        rows.append({
            "query": query,
            "relevant": len(relevant),
            "n_entities_teacher": len(entities["teacher_ids"]),
            "n_entities_topic": len(entities["topic_ids"]),
            "n_kg_expanded": len(kg_scores),
            **metrics,
        })

        print(f"\n  查询: {query}")
        print(f"    实体识别: {len(entities['teacher_ids'])} 教师, "
              f"{len(entities['topic_ids'])} 主题")
        print(f"    KG 扩展: {len(kg_scores)} 教师")
        print(f"    NDCG@10: BM25={metrics['bm25']['ndcg10']:.3f}  "
              f"主题={metrics['topic']['ndcg10']:.3f}  "
              f"KG={metrics['kg']['ndcg10']:.3f}  "
              f"2路混合={metrics['hybrid_2']['ndcg10']:.3f}  "
              f"3路混合={metrics['hybrid_3']['ndcg10']:.3f}")

    # 7. 汇总
    print("\n" + "=" * 60)
    print("汇总结果")
    print("=" * 60)

    def avg(method, key):
        return sum(r[method][key] for r in rows) / len(rows)

    header = f"{'查询':<12s} {'标注':>4s} {'BM25':>6s} {'主题':>6s} {'KG':>6s} {'2路':>6s} {'3路':>6s}"
    print(header)
    print("-" * len(header))
    for r in rows:
        print(f"{r['query']:<12s} {r['relevant']:>4d} "
              f"{r['bm25']['ndcg10']:>6.3f} {r['topic']['ndcg10']:>6.3f} "
              f"{r['kg']['ndcg10']:>6.3f} {r['hybrid_2']['ndcg10']:>6.3f} "
              f"{r['hybrid_3']['ndcg10']:>6.3f}")

    print()
    for method, label in [
        ("bm25", "BM25F"),
        ("topic", "主题模型"),
        ("kg", "KG 扩展"),
        ("hybrid_2", "2路混合 (BM25+主题)"),
        ("hybrid_3", "3路混合 (BM25+主题+KG)"),
    ]:
        print(f"  {label:<24s}  NDCG={avg(method, 'ndcg10'):.4f}  "
              f"MAP={avg(method, 'map10'):.4f}  "
              f"HR={avg(method, 'hr10'):.4f}  "
              f"P5={avg(method, 'p5'):.4f}")

    # 8. 保存结果
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    result = {
        "method": "知识图谱多跳扩展 + BM25F + 主题模型三路融合",
        "kg": {
            "node_types": ["teacher", "topic", "paper", "course"],
            "edge_types": ["collab", "research", "publish", "teach"],
            "max_hops": 2,
            "decay": 0.5,
            "weights": {"bm25": 0.5, "topic": 0.3, "kg": 0.2},
        },
        "per_query": rows,
        "summary": {
            method: {key: round(avg(method, key), 4)
                     for key in ("ndcg10", "map10", "hr10", "p5")}
            for method in ("bm25", "topic", "kg", "hybrid_2", "hybrid_3")
        },
    }

    out_json = OUT_DIR / "kg_search_results.json"
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n已写入 {out_json}")

    # 9. Markdown 报告
    lines = [
        "# 知识图谱增强检索报告",
        "",
        "## 1. 方法",
        "",
        "从数据库和主题模型构建异构图，节点类型：教师、研究主题、论文、课程；"
        "边类型：合作（collab_edges.csv）、研究（NMF 主题分布）、发表（论文）、教学（课程）。",
        "",
        "查询处理流程：",
        "1. **实体识别**：查询分词后匹配教师（方向/关键词/姓名）和研究主题（主题词）",
        "2. **多跳扩展**：从识别实体出发做 2 跳 BFS（decay=0.5），收集邻居教师",
        "3. **三路融合**：BM25F（0.5）+ 主题模型（0.3）+ KG 扩展（0.2），"
        "各分数 min-max 归一后加权，只在 BM25 召回集内生效",
        "",
        "## 2. 逐查询 NDCG@10 对比",
        "",
        "| 查询 | 标注数 | 实体数 | KG 扩展数 | BM25 | 主题 | KG | 2路混合 | 3路混合 |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in rows:
        lines.append(
            f"| {r['query']} | {r['relevant']} | "
            f"{r['n_entities_teacher']}+{r['n_entities_topic']} | "
            f"{r['n_kg_expanded']} | "
            f"{r['bm25']['ndcg10']:.3f} | {r['topic']['ndcg10']:.3f} | "
            f"{r['kg']['ndcg10']:.3f} | {r['hybrid_2']['ndcg10']:.3f} | "
            f"{r['hybrid_3']['ndcg10']:.3f} |"
        )

    lines += [
        "",
        "## 3. 平均指标",
        "",
        "| 方法 | NDCG@10 | MAP@10 | HitRate@10 | P@5 |",
        "| --- | ---: | ---: | ---: | ---: |",
    ]
    for method, label in [
        ("bm25", "BM25F"),
        ("topic", "主题模型"),
        ("kg", "KG 扩展"),
        ("hybrid_2", "2路混合"),
        ("hybrid_3", "3路混合"),
    ]:
        lines.append(
            f"| {label} | {avg(method, 'ndcg10'):.4f} | {avg(method, 'map10'):.4f} | "
            f"{avg(method, 'hr10'):.4f} | {avg(method, 'p5'):.4f} |"
        )

    h2_2 = avg("hybrid_2", "ndcg10")
    h3_3 = avg("hybrid_3", "ndcg10")
    delta = h3_3 - h2_2
    lines += [
        "",
        "## 4. 分析",
        "",
        f"- 2 路混合（BM25+主题）NDCG@10 = {h2_2:.4f}，3 路混合（+KG）= {h3_3:.4f}，"
        f"差异 {delta:+.4f}。",
        "- KG 扩展的价值主要体现在**跨方向查询**：当查询词不直接出现在某教师的"
        "方向字段中，但该教师与直接命中的教师共享主题或有合作关系时，KG 能补充召回。",
        "- 对于高度匹配的查询（如「操作系统」有 8 个直接标注），BM25F 词法匹配已足够，"
        "KG 扩展可能引入噪声。",
        "- 后续可尝试：(a) 按查询类型自适应调整 KG 权重；"
        "(b) 加入论文标题做更细粒度的语义匹配；"
        "(c) 用图神经网络（GCN/GraphSAGE）替代 BFS 扩展。",
        "",
        "## 5. 局限性",
        "",
        "- 合作网络只有 729 节点 / 2938 边，网络较稀疏，2 跳扩展可能引入过多噪声",
        "- 论文标题未参与 KG 边的构建（只有 teacher-paper 边），语义粒度粗",
        "- 主题模型只有 8 个主题，粒度粗，同一主题下不同方向的教师无法区分",
        "- 评估集仅 10 条查询，统计显著性有限",
    ]

    out_md = OUT_DIR / "kg_search_report.md"
    out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已写入 {out_md}")


if __name__ == "__main__":
    main()
