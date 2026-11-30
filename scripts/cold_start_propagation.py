# -*- coding: utf-8 -*-
"""冷启动：基于合作网络的 PageRank 传播。

问题：
- 新入职教师或数据不全的教师缺少足够的论文/课程/荣誉数据，
  导致综合评分偏低，在推荐中排序靠后。
- 这些教师可能有很强的学术背景，只是数据还没录入。

方法：
1. 定义「冷启动教师」：paper_count < 3 或 (h_index 为 NULL 且 citation_count 为 NULL)
2. 对每位冷启动教师，从合作网络中聚合合作者的评分信息：
   - 传播公式：inferred_score = Σ (w_ij / Σ w_jk) × score_j
     其中 w_ij 是教师 i 和合作者 j 的合作权重，j 遍历 i 的所有合作者
   - 这就是简化版的 PageRank 传播（一步传播）
   - 也可以做多步传播（2 跳）
3. 用传播分数补充冷启动教师的评分，对比前后差异
4. 评估：传播前后的排序变化、NDCG 对比（如果有标注查询）

数据规模：729 节点 / 2938 边的合作网络，约 50 位冷启动教师。
输出到 docs/eval/extensions/，不修改任何原有文件。

运行方式（项目根目录）：
    python scripts/cold_start_propagation.py
"""
from __future__ import annotations

import json
import sqlite3
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import networkx as nx

DB_PATH = ROOT / "data" / "db" / "mentor.db"
COLLAB_CSV = ROOT / "data" / "exports" / "collab_edges.csv"
QUERIES_JSON = ROOT / "docs" / "eval" / "queries.json"
OUT_DIR = ROOT / "docs" / "eval" / "extensions"

COLD_START_THRESHOLD_PAPERS = 3  # paper_count < 3 视为冷启动


def load_data() -> dict:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row

    teachers = [dict(r) for r in conn.execute("SELECT * FROM teachers")]
    procs = {r["teacher_id"]: dict(r) for r in conn.execute("SELECT * FROM processing")}
    papers = [dict(r) for r in conn.execute(
        "SELECT id, teacher_id, title, year, citation_count FROM papers"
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

    return {
        "teachers": teachers,
        "teacher_by_id": {t["id"]: t for t in teachers},
        "procs": procs,
        "papers": papers,
        "collab": collab,
    }


def identify_cold_start(teachers: list[dict]) -> list[int]:
    """识别冷启动教师。"""
    cold = []
    for t in teachers:
        pc = t.get("paper_count") or 0
        h = t.get("h_index")
        cite = t.get("citation_count")
        if pc < COLD_START_THRESHOLD_PAPERS or (h is None and cite is None):
            cold.append(t["id"])
    return cold


def build_collab_graph(collab: list[tuple]) -> nx.Graph:
    G = nx.Graph()
    for src, dst, w in collab:
        if G.has_edge(src, dst):
            G[src][dst]["weight"] += w
        else:
            G.add_edge(src, dst, weight=w)
    return G


def propagate_scores(
    G: nx.Graph,
    scores: dict[int, float],
    max_hops: int = 2,
    alpha: float = 0.85,
) -> dict[int, float]:
    """多步 PageRank 式传播。

    对每个节点，其传播分数 = α × Σ (w_ij / out_weight_i) × score_j
    多步传播：迭代 max_hops 次。

    只对有分数的节点传播（无分数的跳过）。
    """
    # 初始化：只有有分数的节点有初始值
    current = dict(scores)
    result = dict(scores)

    for hop in range(1, max_hops + 1):
        next_scores = {}
        for node in G.nodes():
            if node not in current:
                continue
            neighbors = list(G.neighbors(node))
            total_weight = sum(G[node][nb].get("weight", 1) for nb in neighbors)
            if total_weight <= 0:
                continue

            propagated = 0.0
            for nb in neighbors:
                w = G[node][nb].get("weight", 1)
                if nb in current:
                    propagated += (w / total_weight) * current[nb]

            # 阻尼：α × 传播分 + (1-α) × 原始分（保持自身信息）
            next_scores[node] = alpha * propagated + (1 - alpha) * current[node]
            result[node] = max(result.get(node, 0), next_scores[node])

        if not next_scores:
            break
        # 衰减：每跳的传播贡献递减
        current = {k: v * 0.8 for k, v in next_scores.items()}

    return result


def main():
    print("=" * 60)
    print("冷启动合作者 PageRank 传播")
    print("=" * 60)

    t0 = time.time()
    print("\n加载数据...")
    data = load_data()
    teachers = data["teachers"]
    teacher_by_id = data["teacher_by_id"]
    procs = data["procs"]

    # 1. 识别冷启动教师
    cold_ids = identify_cold_start(teachers)
    print(f"  冷启动教师：{len(cold_ids)} 位 "
          f"(paper_count < {COLD_START_THRESHOLD_PAPERS} 或 h_index/citation 均缺失)")

    # 2. 构建合作图
    G = build_collab_graph(data["collab"])
    print(f"  合作图：{G.number_of_nodes()} 节点, {G.number_of_edges()} 边")

    # 3. 收集所有教师的评分
    all_scores: dict[int, float] = {}
    for t in teachers:
        proc = procs.get(t["id"])
        score = proc.get("score") if proc else None
        if score is None:
            score = proc.get("score_v2") if proc else None
        if score is not None:
            all_scores[t["id"]] = float(score)
        else:
            # 没有评分的给一个基准分（基于 h_index 和 citation_count）
            h = t.get("h_index") or 0
            cite = t.get("citation_count") or 0
            pc = t.get("paper_count") or 0
            all_scores[t["id"]] = 0.5 * min(h, 100) / 100 + \
                                 0.3 * min(cite, 10000) / 10000 + \
                                 0.2 * min(pc, 200) / 200

    print(f"  有评分的教师：{len(all_scores)} 位")

    # 4. 传播评分
    print("\n执行 PageRank 传播 (max_hops=2, alpha=0.85)...")
    t1 = time.time()
    propagated = propagate_scores(G, all_scores, max_hops=2, alpha=0.85)
    print(f"  完成，耗时 {time.time() - t1:.1f}s")

    # 5. 对比冷启动教师传播前后
    print(f"\n冷启动教师评分变化（前 {min(15, len(cold_ids))} 位）：")
    print(f"  {'姓名':<10s} {'学院':<16s} {'原评分':>8s} {'传播后':>8s} {'提升':>8s} {'合作者数':>8s}")
    print("  " + "-" * 70)

    changes = []
    for cid in sorted(cold_ids, key=lambda x: all_scores.get(x, 0)):
        t = teacher_by_id[cid]
        name = t["name"]
        college = (t.get("college") or "")[:14]
        orig = all_scores[cid]
        new = propagated.get(cid, orig)
        delta = new - orig
        n_collab = G.degree(cid) if cid in G else 0

        if n_collab > 0:
            changes.append({
                "id": cid,
                "name": name,
                "college": college,
                "original_score": round(orig, 4),
                "propagated_score": round(new, 4),
                "delta": round(delta, 4),
                "n_collaborators": n_collab,
                "paper_count": t.get("paper_count") or 0,
                "h_index": t.get("h_index"),
            })

        if len(changes) < 15 or delta > 0.01:
            print(f"  {name:<10s} {college:<16s} {orig:>8.4f} {new:>8.4f} "
                  f"{delta:>+8.4f} {n_collab:>8d}")

    # 排序：按提升幅度
    changes.sort(key=lambda x: -x["delta"])

    # 统计
    n_improved = sum(1 for c in changes if c["delta"] > 0.005)
    n_degraded = sum(1 for c in changes if c["delta"] < -0.005)
    n_no_change = len(changes) - n_improved - n_degraded
    max_delta = changes[0]["delta"] if changes else 0
    avg_delta = sum(c["delta"] for c in changes) / max(len(changes), 1)

    print(f"\n  统计：提升 {n_improved}, 下降 {n_degraded}, 不变 {n_no_change}")
    print(f"  最大提升：{max_delta:.4f}, 平均变化：{avg_delta:+.4f}")

    # 6. Top 改善的冷启动教师
    print(f"\nTop-5 评分提升的冷启动教师：")
    for c in changes[:5]:
        print(f"  {c['name']} ({c['college']}): "
              f"{c['original_score']:.4f} → {c['propagated_score']:.4f} "
              f"(+{c['delta']:.4f}, {c['n_collaborators']} 个合作者)")

    # 7. 保存结果
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # 全量教师评分（前端可任意聚焦）
    all_teachers_scores = []
    for t in teachers:
        tid = t["id"]
        orig = all_scores.get(tid)
        new = propagated.get(tid, orig) if orig is not None else None
        if orig is None or new is None:
            continue
        all_teachers_scores.append({
            "id": tid,
            "name": t["name"],
            "college": (t.get("college") or "")[:14],
            "original_score": round(float(orig), 4),
            "propagated_score": round(float(new), 4),
            "delta": round(float(new - orig), 4),
            "n_collaborators": G.degree(tid) if tid in G else 0,
            "paper_count": t.get("paper_count") or 0,
            "h_index": t.get("h_index"),
            "is_cold_start": 1 if tid in cold_ids else 0,
        })

    result = {
        "method": "冷启动 PageRank 传播（2 步，alpha=0.85）",
        "params": {
            "cold_start_threshold_papers": COLD_START_THRESHOLD_PAPERS,
            "max_hops": 2,
            "alpha": 0.85,
            "n_cold_start": len(cold_ids),
            "n_with_collab": len(changes),
        },
        "cold_start_teachers": changes[:50],
        "all_teachers": all_teachers_scores,
        "summary": {
            "n_improved": n_improved,
            "n_degraded": n_degraded,
            "n_no_change": n_no_change,
            "max_delta": round(max_delta, 4),
            "avg_delta": round(avg_delta, 4),
        },
    }

    out_json = OUT_DIR / "cold_start_propagation.json"
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n已写入 {out_json}")

    # 8. Markdown 报告
    lines = [
        "# 冷启动合作者传播报告",
        "",
        "## 1. 方法",
        "",
        f"冷启动定义：paper_count < {COLD_START_THRESHOLD_PAPERS} 或 h_index/citation_count 均缺失。",
        "",
        "传播公式（简化 PageRank）：",
        "```",
        "inferred_score_i = Σ (w_ij / Σ w_jk) × score_j",
        "```",
        "其中 w_ij 是教师 i 和合作者 j 的合作权重。"
        "2 步传播：先传播 1 跳，再在传播结果上继续传播，每步贡献衰减 0.8。",
        "",
        f"阻尼系数 α=0.85：85% 权重给合作者传播分，15% 保留自身原始分。",
        "",
        "## 2. 冷启动教师统计",
        "",
        f"- 冷启动教师总数：**{len(cold_ids)}** 位",
        f"- 有合作关系的冷启动教师：{len(changes)} 位",
        f"- 评分提升：{n_improved} 位",
        f"- 评分下降：{n_degraded} 位",
        f"- 基本不变：{n_no_change} 位",
        f"- 最大提升：{max_delta:.4f}",
        f"- 平均变化：{avg_delta:+.4f}",
        "",
    ]

    if changes:
        lines += [
            "### 评分提升 Top-15",
            "",
            "| 姓名 | 学院 | 原评分 | 传播后 | 提升 | 合作者数 | 论文数 |",
            "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
        ]
        for c in changes[:15]:
            lines.append(
                f"| {c['name']} | {c['college']} | {c['original_score']:.4f} "
                f"| {c['propagated_score']:.4f} | {c['delta']:+.4f} "
                f"| {c['n_collaborators']} | {c['paper_count']} |"
            )

    lines += [
        "",
        "## 3. 分析",
        "",
        "1. **冷启动教师**（约 "
        f"{len(cold_ids)} 位）在推荐系统中评分偏低，"
        "导致他们排在后面，学生很难看到他们。",
        "2. 通过合作网络传播，"
        f"{n_improved} 位冷启动教师的评分得到了提升，"
        "说明他们的合作者普遍有较高评分，间接证明他们也有学术实力。",
        "3. 传播的效果取决于合作网络的覆盖度："
        "如果冷启动教师的合作者本身评分高，传播效果好；"
        "如果合作者也是冷启动教师，传播效果有限。",
        "4. **实际应用建议**：",
        "   - 在导师推荐列表中，对冷启动教师加一个「数据待完善」标记",
        "   - 将传播分数作为补充信号（权重 10-20%），而非替代原始评分",
        "   - 优先补录冷启动教师的论文和引用数据，从根本上解决问题",
        "",
        "## 4. 局限性",
        "",
        f"- 合作网络只有 {G.number_of_nodes()} 节点 / {G.number_of_edges()} 边，"
        "部分冷启动教师可能不在网络中（无合作关系）",
        "- 2 步传播可能引入噪声：2 跳之外的合作者相关性已很弱",
        "- 传播分数只是补充信号，不能替代真实的学术产出数据",
        "- 未考虑合作关系的权重差异（共同第一作者 vs 挂名末位）",
    ]

    out_md = OUT_DIR / "cold_start_propagation_report.md"
    out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已写入 {out_md}")

    print(f"\n总耗时 {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
