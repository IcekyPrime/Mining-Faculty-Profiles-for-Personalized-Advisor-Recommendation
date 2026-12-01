# -*- coding: utf-8 -*-
"""Node2Vec 图嵌入 + 中心性异常检测。

方法：
1. 从 collab_edges.csv 构建加权无向图
2. 图嵌入：
   - 首选 node2vec（需安装 gensim + node2vec）
   - Fallback：基于随机游走的伪嵌入（随机游走 + 词袋 → SVD 降维）
3. 中心性异常检测：
   - 对每个教师计算 degree、betweenness、PageRank
   - 用 Z-score（z > 2.5）识别异常高/低中心性的教师
   - 异常高：枢纽/桥梁型教师（跨方向推荐价值）
   - 异常低：孤立教师（可能有数据缺失或新入职）

数据规模：773 位教师节点（含零度节点）/ 2938 条合作边。
输出到 docs/eval/extensions/，不修改任何原有文件。

运行方式（项目根目录）：
    python scripts/graph_embeddings.py
"""
from __future__ import annotations

import json
import math
import random
import sqlite3
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import numpy as np
import networkx as nx

DB_PATH = ROOT / "data" / "db" / "mentor.db"
COLLAB_CSV = ROOT / "data" / "exports" / "collab_edges.csv"
OUT_DIR = ROOT / "docs" / "eval" / "extensions"

EMBED_DIM = 32
N_WALKS = 10
WALK_LENGTH = 40
RETURN_BIAS = 1.0  # p: 控制回溯
FORWARD_BIAS = 1.0  # q: 控制探索


def load_graph() -> nx.Graph:
    """从 collab_edges.csv 构建加权无向图。"""
    G = nx.Graph()
    with open(COLLAB_CSV, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("src,"):
                continue
            parts = line.split(",")
            if len(parts) < 3:
                continue
            src, dst, weight = int(parts[0]), int(parts[1]), int(parts[2])
            if G.has_edge(src, dst):
                G[src][dst]["weight"] += weight
            else:
                G.add_edge(src, dst, weight=weight)
    # 无合作边的教师也必须保留为零度节点，保证全量覆盖和孤立检测。
    conn = sqlite3.connect(str(DB_PATH))
    G.add_nodes_from(row[0] for row in conn.execute("SELECT id FROM teachers"))
    conn.close()
    return G


def load_names() -> dict[int, dict]:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "SELECT id, name, college, title, research_directions FROM teachers"
    ).fetchall()
    conn.close()
    return {r["id"]: dict(r) for r in rows}


# ── 图嵌入 ───────────────────────────────────────────────────────────────
def random_walk(G: nx.Graph, start: int, length: int,
                p: float = 1.0, q: float = 1.0,
                rng: random.Random | None = None) -> list[int]:
    """带 Node2Vec 偏置的随机游走。

    转移概率：
    - t = 0（回到前一个节点）：prob = 1/p * w
    - t = 1（与当前节点距离为 1 的邻居）：prob = 1 * w
    - t = 2（与当前节点距离为 2 的节点）：prob = 1/q * w
    """
    rng = rng or random.Random()
    walk = [start]
    if start not in G:
        return walk

    prev = None
    for _ in range(length):
        curr = walk[-1]
        if prev is not None and prev in G:
            neighbors = list(G.neighbors(curr))
            weights = []
            for t in neighbors:
                if t == prev:
                    w = 1.0 / p * (G[curr][t].get("weight", 1))
                elif t in G[prev]:
                    w = 1.0 * (G[curr][t].get("weight", 1))
                else:
                    w = 1.0 / q * (G[curr][t].get("weight", 1))
                weights.append((t, w))
        else:
            neighbors = list(G.neighbors(curr))
            weights = [(t, G[curr][t].get("weight", 1)) for t in neighbors]

        if not weights:
            break
        total = sum(w for _, w in weights)
        r = rng.random() * total
        cumulative = 0.0
        chosen = neighbors[-1]
        for t, w in weights:
            cumulative += w
            if r <= cumulative:
                chosen = t
                break
        walk.append(chosen)
        prev = curr

    return walk


def node2vec_embed(G: nx.Graph, dim: int = 32,
                   n_walks: int = 10, walk_len: int = 40,
                   p: float = 1.0, q: float = 1.0,
                   seed: int = 42) -> tuple[dict[int, list[float]], str]:
    """图嵌入：优先 node2vec 库，fallback 到随机游走 + 词袋 + SVD。

    返回 (embeddings: {node: [dim floats]}, method: str)
    """
    # 尝试 node2vec 库
    try:
        from node2vec import Node2Vec
        from gensim.models import Word2Vec

        n2v = Node2Vec(
            G, dimension=dim, walk_length=walk_len,
            num_walks=n_walks, p=p, q=q,
            workers=1, seed=seed,
        )
        model = n2v.fit(window=10, min_count=1, batch_words=4)
        embeddings = {node: model.wv[node] for node in G.nodes() if node in model.wv}
        return embeddings, "node2vec"
    except (ImportError, Exception):
        pass

    # Fallback：随机游走 + 词袋 + SVD
    print("  node2vec 不可用，使用随机游走 + 词袋 + SVD fallback")
    rng = random.Random(seed)
    nodes = sorted(G.nodes())
    corpus = []

    for _ in range(n_walks):
        for node in nodes:
            walk = random_walk(G, node, walk_len, p, q, rng)
            if len(walk) >= 2:
                corpus.append(walk)

    # 词袋：从每个节点出发的随机游走，统计游走中出现的其他节点
    # node_vocab[start_node][other_node] = 出现次数
    node_vocab: dict[int, Counter] = {node: Counter() for node in nodes}
    for walk in corpus:
        start = walk[0]
        # 用 walk 中所有出现（去重后加权）作为该 start 的"文档"
        for node in set(walk[1:]):  # 排除起点自身
            node_vocab[start][node] += 1

    # 构建矩阵：n_nodes x n_nodes
    node_to_idx = {node: i for i, node in enumerate(nodes)}
    n_nodes = len(nodes)
    X = np.zeros((n_nodes, n_nodes), dtype=np.float32)
    for i, node in enumerate(nodes):
        for other, count in node_vocab[node].items():
            j = node_to_idx.get(other)
            if j is not None:
                X[i, j] = count

    # TF-IDF 加权（IDF 让稀有邻居更重要）
    doc_freq = (X > 0).astype(np.float32).sum(axis=0)
    idf = np.log((1 + n_nodes) / (1 + doc_freq)) + 1.0
    X = X * idf  # 每列乘以 IDF

    # L2 归一化每行
    row_norms = np.linalg.norm(X, axis=1, keepdims=True)
    row_norms[row_norms == 0] = 1.0
    X = X / row_norms

    # SVD 降维
    dim = min(dim, n_nodes - 1, X.shape[1] - 1)
    try:
        U, S, Vt = np.linalg.svd(X, full_matrices=False)
        emb_matrix = U[:, :dim] * S[:dim]
    except np.linalg.LinAlgError:
        X_centered = X - X.mean(axis=0)
        _, Vt = np.linalg.eigh(X_centered.T @ X_centered / (n_nodes - 1))
        emb_matrix = X_centered @ Vt[:, ::-1][:, :dim]

    embeddings = {
        node: emb_matrix[i].tolist()
        for i, node in enumerate(nodes)
    }
    return embeddings, "random_walk_svd"


# ── 中心性异常检测 ──────────────────────────────────────────────────────
def detect_centrality_anomalies(G: nx.Graph, names: dict[int, dict]) -> dict:
    """计算中心性指标并用 Z-score 检测异常。"""
    # 计算中心性
    degree = dict(G.degree())
    betweenness = nx.betweenness_centrality(G)
    pagerank = nx.pagerank(G, alpha=0.85, max_iter=200)

    def zscore_distribute(values: dict[int, float]) -> dict[int, float]:
        vals = list(values.values())
        if not vals:
            return {}
        mean = sum(vals) / len(vals)
        var = sum((v - mean) ** 2 for v in vals) / len(vals)
        std = math.sqrt(var) if var > 0 else 1.0
        return {k: (v - mean) / std for k, v in values.items()}

    z_degree = zscore_distribute(degree)
    z_between = zscore_distribute(betweenness)
    z_pagerank = zscore_distribute(pagerank)

    Z_THRESHOLD = 2.5
    anomalies = {
        "hub": [],      # 异常高的度中心性（枢纽型）
        "bridge": [],   # 异常高的介数中心性（桥梁型）
        "influencer": [],  # 异常高的 PageRank
        "isolated": [],   # 异常低的度中心性（孤立型）
    }

    for node in G.nodes():
        name = names.get(node, {}).get("name", f"#{node}")
        college = names.get(node, {}).get("college", "")
        title = names.get(node, {}).get("title", "")

        if z_degree[node] > Z_THRESHOLD:
            anomalies["hub"].append({
                "id": node, "name": name, "college": college, "title": title,
                "degree": degree[node], "z_degree": round(z_degree[node], 2),
                "z_betweenness": round(z_between[node], 2),
                "z_pagerank": round(z_pagerank[node], 2),
            })
        if z_between[node] > Z_THRESHOLD:
            anomalies["bridge"].append({
                "id": node, "name": name, "college": college, "title": title,
                "betweenness": round(betweenness[node], 4),
                "z_betweenness": round(z_between[node], 2),
                "degree": degree[node],
            })
        if z_pagerank[node] > Z_THRESHOLD:
            anomalies["influencer"].append({
                "id": node, "name": name, "college": college, "title": title,
                "pagerank": round(pagerank[node], 6),
                "z_pagerank": round(z_pagerank[node], 2),
                "degree": degree[node],
            })
        if degree[node] == 0 or z_degree[node] < -Z_THRESHOLD:
            anomalies["isolated"].append({
                "id": node, "name": name, "college": college, "title": title,
                "degree": degree[node], "z_degree": round(z_degree[node], 2),
            })

    for key in anomalies:
        anomalies[key].sort(key=lambda x: abs(
            x.get("z_degree", x.get("z_betweenness", x.get("z_pagerank", 0)))
        ), reverse=True)

    return {
        "hub": anomalies["hub"][:20],
        "bridge": anomalies["bridge"][:20],
        "influencer": anomalies["influencer"][:20],
        "isolated": anomalies["isolated"],
        "threshold": Z_THRESHOLD,
        "n_nodes": G.number_of_nodes(),
        "n_edges": G.number_of_edges(),
    }


# ── 基于嵌入的相似教师 ──────────────────────────────────────────────────
def embedding_similarity(embeddings: dict[int, list[float]],
                         node: int, top_k: int = 5) -> list[dict]:
    """用余弦相似度找最相似的 top_k 个教师。"""
    if node not in embeddings:
        return []
    vec_a = np.array(embeddings[node])
    norm_a = np.linalg.norm(vec_a) or 1.0
    similarities = []
    for other, vec_b in embeddings.items():
        if other == node:
            continue
        vec_b = np.array(vec_b)
        norm_b = np.linalg.norm(vec_b) or 1.0
        sim = float(np.dot(vec_a, vec_b) / (norm_a * norm_b))
        similarities.append((other, sim))
    similarities.sort(key=lambda x: -x[1])
    return [{"id": tid, "similarity": round(s, 4)} for tid, s in similarities[:top_k]]


# ── 主流程 ───────────────────────────────────────────────────────────────
def main():
    print("=" * 60)
    print("Node2Vec 图嵌入 + 中心性异常检测")
    print("=" * 60)

    t0 = time.time()
    print("\n加载数据...")
    G = load_graph()
    names = load_names()
    print(f"  {G.number_of_nodes()} 节点, {G.number_of_edges()} 边")

    # 1. 图嵌入
    print(f"\n计算图嵌入 (dim={EMBED_DIM}, walks={N_WALKS}, walk_len={WALK_LENGTH})...")
    t1 = time.time()
    embeddings, method = node2vec_embed(
        G, dim=EMBED_DIM, n_walks=N_WALKS,
        walk_len=WALK_LENGTH, p=RETURN_BIAS, q=FORWARD_BIAS,
    )
    print(f"  方法: {method}, 耗时 {time.time() - t1:.1f}s, "
          f"{len(embeddings)} 个嵌入")

    # 2. 中心性异常检测
    print("\n检测中心性异常...")
    t2 = time.time()
    anomalies = detect_centrality_anomalies(G, names)
    print(f"  完成，耗时 {time.time() - t2:.1f}s")
    print(f"  枢纽型 (z_degree > {anomalies['threshold']}): {len(anomalies['hub'])}")
    print(f"  桥梁型 (z_between > {anomalies['threshold']}): {len(anomalies['bridge'])}")
    print(f"  影响力型 (z_pagerank > {anomalies['threshold']}): {len(anomalies['influencer'])}")
    print(f"  孤立型 (degree=0 或 z_degree < -{anomalies['threshold']}): {len(anomalies['isolated'])}")

    # 3. Top 相似教师（随机选 5 个高中心性节点）
    print("\n计算嵌入相似教师（Top-5 枢纽教师）...")
    top_hubs = anomalies["hub"][:5]
    similar_results = {}
    for hub in top_hubs:
        sims = embedding_similarity(embeddings, hub["id"], top_k=5)
        similar_results[hub["name"]] = [
            {
                "id": s["id"],
                "name": names.get(s["id"], {}).get("name", f"#{s['id']}"),
                "college": names.get(s["id"], {}).get("college", ""),
                "similarity": s["similarity"],
            }
            for s in sims
        ]
        print(f"  {hub['name']} 的 Top-5 相似: ", end="")
        for s in similar_results[hub["name"]]:
            print(f"{s['name']}({s['similarity']:.3f})", end="  ")
        print()

    # 4. 保存结果
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # 导出全量教师节点向量（含零度节点），前端可计算任意教师投影/相似度
    emb_summary = {
        "method": method,
        "dim": EMBED_DIM,
        "n_nodes": len(embeddings),
        "n_walks": N_WALKS,
        "walk_len": WALK_LENGTH,
        "p": RETURN_BIAS,
        "q": FORWARD_BIAS,
        "all_nodes": {
            str(node): [round(v, 4) for v in vec]
            for node, vec in sorted(embeddings.items())
        },
    }

    result = {
        "embedding": emb_summary,
        "anomalies": anomalies,
        "similar_teachers": similar_results,
    }

    out_json = OUT_DIR / "graph_embeddings.json"
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n已写入 {out_json}")

    # 5. Markdown 报告
    lines = [
        "# 图嵌入与中心性异常检测报告",
        "",
        "## 1. 方法",
        "",
        "### 1.1 图嵌入",
        "",
        f"对合作网络（{G.number_of_nodes()} 节点 / {G.number_of_edges()} 边）做 Node2Vec 嵌入：",
        f"- 维度：{EMBED_DIM}",
        f"- 随机游走：{N_WALKS} 次 × {WALK_LENGTH} 步",
        f"- 参数：p={RETURN_BIAS}（回溯概率），q={FORWARD_BIAS}（探索概率）",
        f"- 实际方法：{method}",
        "",
        "### 1.2 中心性异常检测",
        "",
        f"对 degree、betweenness、PageRank 三种中心性做 Z-score 标准化，"
        f"|z| > {anomalies['threshold']} 判定为异常：",
        "",
        "- **枢纽型**（z_degree 异常高）：合作网络中最活跃，是资源汇聚点",
        "- **桥梁型**（z_between 异常高）：连接不同社区，跨方向推荐价值高",
        "- **影响力型**（z_pagerank 异常高）：不仅自身合作多，且合作对象也重要",
        "- **孤立型**（degree=0 或 z_degree 异常低）：无合作边或合作极少，可能有数据缺失或新入职",
        "",
        "## 2. 异常检测结果",
        "",
        f"检测阈值：|z| > {anomalies['threshold']}",
        "",
    ]

    for key, label in [("hub", "枢纽型"), ("bridge", "桥梁型"),
                        ("influencer", "影响力型"), ("isolated", "孤立型")]:
        items = anomalies[key]
        lines.append(f"### {label}（{len(items)} 位）")
        lines.append("")
        if key == "hub":
            lines.append("| 姓名 | 学院 | 职称 | 度数 | z_degree | z_betweenness | z_pagerank |")
            lines.append("| --- | --- | --- | ---: | ---: | ---: | ---: |")
            for a in items[:10]:
                lines.append(f"| {a['name']} | {a['college']} | {a['title']} | "
                             f"{a['degree']} | {a['z_degree']} | {a['z_betweenness']} | {a['z_pagerank']} |")
        elif key == "bridge":
            lines.append("| 姓名 | 学院 | 职称 | 介数中心性 | z_betweenness | 度数 |")
            lines.append("| --- | --- | --- | ---: | ---: | ---: |")
            for a in items[:10]:
                lines.append(f"| {a['name']} | {a['college']} | {a['title']} | "
                             f"{a['betweenness']} | {a['z_betweenness']} | {a['degree']} |")
        elif key == "influencer":
            lines.append("| 姓名 | 学院 | 职称 | PageRank | z_pagerank | 度数 |")
            lines.append("| --- | --- | --- | ---: | ---: | ---: |")
            for a in items[:10]:
                lines.append(f"| {a['name']} | {a['college']} | {a['title']} | "
                             f"{a['pagerank']} | {a['z_pagerank']} | {a['degree']} |")
        else:
            lines.append("| 姓名 | 学院 | 职称 | 度数 | z_degree |")
            lines.append("| --- | --- | --- | ---: | ---: |")
            for a in items[:10]:
                lines.append(f"| {a['name']} | {a['college']} | {a['title']} | "
                             f"{a['degree']} | {a['z_degree']} |")
        lines.append("")

    # 3. 嵌入相似
    lines += ["## 3. 嵌入相似教师（Top-5 枢纽教师）", ""]
    for hub_name, sims in similar_results.items():
        lines.append(f"**{hub_name}** 的相似教师：")
        lines.append("")
        for s in sims:
            lines.append(f"- {s['name']}（{s['college']}）：相似度 {s['similarity']:.4f}")
        lines.append("")

    lines += [
        "## 4. 分析",
        "",
        "1. **枢纽型教师**在合作网络中连接大量其他教师，适合需要广泛学术资源的学生。"
        "在导师推荐中，可以作为「综合型导师」的首选。",
        "2. **桥梁型教师**连接不同社区（研究方向），适合希望跨方向拓展的学生。"
        "这些教师的论文往往跨领域，合作网络中处于「中间人」位置。",
        "3. **影响力型教师**的 PageRank 高不仅因为自身合作多，还因为合作对象本身"
        "也是重要节点，形成「强强联合」效应。",
        "4. **孤立型教师**可能有两种情况：(a) 数据缺失（论文/合作未录入）；"
        "(b) 新入职或研究方向非常小众。在推荐系统中应谨慎处理。",
        "",
        "5. 图嵌入可进一步用于：",
        "- 教师相似度推荐（基于嵌入的 k-NN）",
        "- 网络补全（预测缺失的合作关系）",
        "- 异常检测（嵌入空间中的离群点）",
        "",
        "## 5. 局限性",
        "",
        f"- 合作网络只有 {G.number_of_nodes()} 节点 / {G.number_of_edges()} 边，"
        "密度较低，嵌入质量受网络稀疏度影响",
        f"- 实际方法为 {method}，{'是 Node2Vec 标准实现' if method == 'node2vec' else '是随机游走 + SVD 的简化版，不是真正的 Word2Vec/Sklearn 嵌入'}",
        "- 未使用论文共著、课程共授等多类型边，只用了单一的合作网络",
        "- Z-score 假设中心性分布近似正态，实际可能是重尾分布，"
        "可考虑用 IQR 方法替代",
    ]

    out_md = OUT_DIR / "graph_embeddings_report.md"
    out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已写入 {out_md}")

    print(f"\n总耗时 {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
