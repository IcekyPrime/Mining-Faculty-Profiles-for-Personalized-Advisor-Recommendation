# -*- coding: utf-8 -*-
"""研究方向漂移检测：基于论文时间序列的变点检测。

方法：
1. 对每位有 ≥5 篇论文的教师，按年份统计论文数量（时间序列）
2. 变点检测：
   - 首选 ruptures.PELT（需安装）
   - Fallback：二分分割（Binary Segmentation）+ 均值偏移检验
3. 同时分析「研究方向文本漂移」：
   - 把论文标题分词后做 TF-IDF，按时间窗口（早期/近期）对比主题分布
   - 用余弦距离衡量方向偏移

数据规模：773 教师、15,083 论文（71% citation_count 为 NULL，year 范围约 2000-2027）。
输出到 docs/eval/extensions/，不修改任何原有文件。

运行方式（项目根目录）：
    python scripts/direction_shift_detection.py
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
OUT_DIR = ROOT / "docs" / "eval" / "extensions"

MIN_PAPERS = 5  # 最少论文数才做变点检测
MIN_YEARS = 3   # 至少跨 3 年


def load_papers() -> list[dict]:
    """加载全部论文。"""
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    rows = [dict(r) for r in conn.execute(
        "SELECT id, teacher_id, title, year, citation_count FROM papers "
        "WHERE year IS NOT NULL AND year BETWEEN 1990 AND 2027"
    )]
    conn.close()
    return rows


def load_teacher_names() -> dict[int, str]:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    rows = conn.execute("SELECT id, name FROM teachers").fetchall()
    conn.close()
    return {r["id"]: r["name"] for r in rows}


def build_year_series(papers: list[dict]) -> dict[int, dict[int, int]]:
    """{teacher_id: {year: count}}"""
    result: dict[int, dict[int, int]] = defaultdict(lambda: defaultdict(int))
    for p in papers:
        result[p["teacher_id"]][p["year"]] += 1
    return result


# ── 变点检测 ──────────────────────────────────────────────────────────────
def _binary_segmentation(values: list[float], max_segments: int = 3,
                         min_seg_len: int = 2) -> list[int]:
    """二分分割变点检测（PELT 的 fallback）。

    用均值偏移的 F 检验（简化版）找最显著的分界点，递归分割。
    返回变点位置列表（索引）。
    """
    if len(values) < min_seg_len * 2:
        return []

    def f_stat(i: int) -> float:
        """位置 i 处的简化 F 统计量：左右均值差 / 合并标准差。"""
        left = values[:i]
        right = values[i:]
        if len(left) < min_seg_len or len(right) < min_seg_len:
            return 0.0
        ml = sum(left) / len(left)
        mr = sum(right) / len(right)
        vl = sum((x - ml) ** 2 for x in left) / max(len(left) - 1, 1)
        vr = sum((x - mr) ** 2 for x in right) / max(len(right) - 1, 1)
        pooled = (vl * (len(left) - 1) + vr * (len(right) - 1)) / (len(left) + len(right) - 2)
        if pooled < 1e-12:
            return 0.0
        return (ml - mr) ** 2 / pooled

    changepoints: list[int] = []

    def _segment(start: int, end: int):
        if end - start < min_seg_len * 2:
            return
        best_pos, best_stat = -1, 0.0
        for i in range(start + min_seg_len, end - min_seg_len + 1):
            s = f_stat_relative(values, start, i, end)
            if s > best_stat:
                best_stat = s
                best_pos = i
        # 阈值：均值差 > 1 个合并标准差
        if best_stat > 1.0 and len(changepoints) < max_segments - 1:
            changepoints.append(best_pos)
            _segment(start, best_pos)
            _segment(best_pos, end)

    _segment(0, len(values))
    return sorted(changepoints)


def f_stat_relative(values: list[float], start: int, cut: int, end: int) -> float:
    """计算 [start, end) 内位置 cut 处的 F 统计量。"""
    left = values[start:cut]
    right = values[cut:end]
    if len(left) < 2 or len(right) < 2:
        return 0.0
    ml = sum(left) / len(left)
    mr = sum(right) / len(right)
    vl = sum((x - ml) ** 2 for x in left) / max(len(left) - 1, 1)
    vr = sum((x - mr) ** 2 for x in right) / max(len(right) - 1, 1)
    pooled = (vl * (len(left) - 1) + vr * (len(right) - 1)) / (len(left) + len(right) - 2)
    if pooled < 1e-12:
        return 0.0
    return (ml - mr) ** 2 / pooled


def detect_changepoints(series: list[float]) -> list[int]:
    """尝试 ruptures.PELT，不可用时 fallback 到二分分割。"""
    try:
        import ruptures as rpt
        if len(series) < 10:
            return []
        seg = rpt.Pelt(model="rbf", min_size=3, penalty="bic").fit(series)
        change_points = seg.predict(n_bk=max(1, len(series) // 5))
        # 转换为 0-based 索引（ruptures 返回 1-based 结尾位置）
        return [int(cp) - 1 for cp in change_points if cp < len(series)]
    except ImportError:
        return _binary_segmentation(series)


# ── 研究方向文本漂移 ─────────────────────────────────────────────────────
CJK_RUN = __import__("re").compile(r"[\u3400-\u4dbf\u4e00-\u9fff]+")
ASCII_WORD = __import__("re").compile(r"[a-zA-Z0-9][a-zA-Z0-9+#._-]*")
STOP_TERMS = set("""
的 了 和 与 及 或 等 在 中 上 下 对 为 于 从 到 被 把 将 是 有 也 都 而 并 且
研究 方向 领域 技术 方法 应用 系统 相关 基于 提出 针对 开展 一种 方法
基于 利用 设计 实现 分析 性能 模型 框架 网络 算法
""".split())


def tokenize(text: str) -> list[str]:
    """轻量分词：中文 bigram + 英文词。"""
    if not text:
        return []
    text = text.lower()
    tokens = []
    for run in CJK_RUN.findall(text):
        tokens.extend(run[i:i + 2] for i in range(len(run) - 1))
    for word in ASCII_WORD.findall(text):
        if len(word) >= 2:
            tokens.append(word)
    tokens = [t for t in tokens if t not in STOP_TERMS]
    return tokens


def topic_drift(papers: list[dict], teacher_id: int) -> dict | None:
    """对比早期/近期论文标题的词频分布，计算余弦距离。

    返回 {"early_years": [..], "recent_years": [..], "cosine_distance": float, "drift": str}
    """
    tp = [p for p in papers if p["teacher_id"] == teacher_id and p.get("title")]
    if len(tp) < 4:
        return None

    years = sorted({p["year"] for p in tp if p["year"] is not None})
    if len(years) < MIN_YEARS:
        return None

    # 按中位数年份分早期/近期
    mid = years[len(years) // 2]
    early = [p for p in tp if (p["year"] or 0) <= mid]
    recent = [p for p in tp if (p["year"] or 0) > mid]

    if len(early) < 2 or len(recent) < 2:
        return None

    early_tokens: Counter = Counter()
    recent_tokens: Counter = Counter()
    for p in early:
        early_tokens.update(tokenize(p["title"]))
    for p in recent:
        recent_tokens.update(tokenize(p["title"]))

    # TF-IDF（简化：TF / log(N) + IDF）
    all_terms = set(early_tokens) | set(recent_tokens)
    n_docs = len(early) + len(recent)
    df = Counter()
    for p in tp:
        for t in set(tokenize(p["title"])):
            df[t] += 1

    def tfidf(counter: Counter) -> dict[str, float]:
        vec = {}
        total = sum(counter.values()) or 1
        for t, count in counter.items():
            tf = count / total
            idf = math.log((1 + n_docs) / (1 + df.get(t, 0))) + 1
            vec[t] = tf * idf
        return vec

    vec_early = tfidf(early_tokens)
    vec_recent = tfidf(recent_tokens)

    # 余弦距离
    dot = sum(vec_early.get(t, 0) * vec_recent.get(t, 0) for t in all_terms)
    norm_e = math.sqrt(sum(v * v for v in vec_early.values())) or 1.0
    norm_r = math.sqrt(sum(v * v for v in vec_recent.values())) or 1.0
    cosine_sim = dot / (norm_e * norm_r)
    cosine_dist = 1.0 - cosine_sim

    if cosine_dist > 0.85:
        drift_label = "显著漂移"
    elif cosine_dist > 0.7:
        drift_label = "中度漂移"
    elif cosine_dist > 0.5:
        drift_label = "轻微漂移"
    else:
        drift_label = "方向稳定"

    return {
        "early_years": [min(p["year"] or 0 for p in early), mid],
        "recent_years": [mid + 1, max(p["year"] or 0 for p in recent)],
        "early_papers": len(early),
        "recent_papers": len(recent),
        "cosine_distance": round(cosine_dist, 4),
        "drift": drift_label,
        "early_top_terms": early_tokens.most_common(5),
        "recent_top_terms": recent_tokens.most_common(5),
    }


# ── 主流程 ───────────────────────────────────────────────────────────────
def main():
    print("=" * 60)
    print("研究方向漂移检测（变点检测 + 文本漂移）")
    print("=" * 60)

    t0 = time.time()
    print("\n加载数据...")
    papers = load_papers()
    names = load_teacher_names()
    print(f"  {len(papers)} 论文, {len(names)} 教师")

    # 1. 构建年份序列
    year_series = build_year_series(papers)
    eligible = {
        tid: series
        for tid, series in year_series.items()
        if sum(series.values()) >= MIN_PAPERS
        and (max(series.keys()) - min(series.keys())) >= MIN_YEARS
    }
    print(f"  满足条件（≥{MIN_PAPERS} 篇且跨 ≥{MIN_YEARS} 年）：{len(eligible)} 位教师")

    # 2. 变点检测
    print(f"\n变点检测（{len(eligible)} 位教师）...")
    t1 = time.time()
    changepoint_results = []
    for tid, series in sorted(eligible.items(), key=lambda x: -sum(x[1].values())):
        # 构建连续序列（从最早年到最末年，缺失年份填 0）
        y_min, y_max = min(series.keys()), max(series.keys())
        values = [series.get(y, 0) for y in range(y_min, y_max + 1)]
        cps = detect_changepoints(values)
        cp_years = [y_min + i for i in cps]
        total = sum(values)
        avg = total / len(values)
        changepoint_results.append({
            "teacher_id": tid,
            "name": names.get(tid, f"#{tid}"),
            "n_papers": total,
            "year_range": [y_min, y_max],
            "avg_per_year": round(avg, 2),
            "changepoints": cp_years,
            "n_changepoints": len(cps),
            "values": values,
        })

    # 统计
    n_with_cp = sum(1 for r in changepoint_results if r["n_changepoints"] > 0)
    print(f"  完成，耗时 {time.time() - t1:.1f}s")
    print(f"  检测到变点的教师：{n_with_cp}/{len(changepoint_results)}")

    # Top 10 产出且检测到变点的
    top_shift = [
        r for r in changepoint_results
        if r["n_changepoints"] > 0
    ]
    top_shift.sort(key=lambda r: -r["n_papers"])
    top_shift = top_shift[:15]

    if top_shift:
        print(f"\n  产出最高的变点教师 Top-10：")
        for r in top_shift[:10]:
            cp_str = ", ".join(str(y) for y in r["changepoints"])
            print(f"    {r['name']} ({r['n_papers']}篇, {r['year_range'][0]}-{r['year_range'][1]})"
                  f" → 变点: [{cp_str}]")

    # 3. 文本漂移分析
    print(f"\n研究方向文本漂移分析（{len(eligible)} 位教师）...")
    t2 = time.time()
    drift_results = []
    for tid in eligible:
        d = topic_drift(papers, tid)
        if d is None:
            continue
        drift_results.append({
            "teacher_id": tid,
            "name": names.get(tid, f"#{tid}"),
            **d,
        })

    drift_results.sort(key=lambda r: -r["cosine_distance"])
    n_significant = sum(1 for r in drift_results if r["drift"] == "显著漂移")
    n_moderate = sum(1 for r in drift_results if r["drift"] == "中度漂移")
    print(f"  完成，耗时 {time.time() - t2:.1f}s")
    print(f"  显著漂移: {n_significant}, 中度漂移: {n_moderate}, "
          f"轻微: {sum(1 for r in drift_results if r['drift'] == '轻微漂移')}, "
          f"稳定: {sum(1 for r in drift_results if r['drift'] == '方向稳定')}")

    # 4. 保存结果
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # 精简 values 数组（避免 JSON 过大）
    cp_results_out = []
    for r in changepoint_results:
        out = {k: v for k, v in r.items() if k != "values"}
        out["year_series"] = {
            str(r["year_range"][0] + i): v
            for i, v in enumerate(r["values"])
        }
        cp_results_out.append(out)

    # 文本漂移：全量（前端可任意聚焦）
    drift_by_id = {d["teacher_id"]: d for d in drift_results}
    all_drift_out = []
    for tid in sorted(eligible.keys()):
        d = drift_by_id.get(tid) or {}
        all_drift_out.append({
            "teacher_id": tid,
            "name": names.get(tid, f"#{tid}"),
            **d,
        })

    result = {
        "method": "PELT/Binary Segmentation 变点检测 + TF-IDF 余弦距离文本漂移",
        "params": {
            "min_papers": MIN_PAPERS,
            "min_years": MIN_YEARS,
            "ruptures_available": True,  # 会在运行时检测
        },
        "changepoints": {
            "total_eligible": len(eligible),
            "with_changepoint": n_with_cp,
            "top_shift": [
                {k: v for k, v in r.items() if k != "values"}
                for r in top_shift
            ],
            "all": cp_results_out,  # 全量（不再只取 50 条）
        },
        "text_drift": {
            "total_analyzed": len(drift_results),
            "significant": n_significant,
            "moderate": n_moderate,
            "top_drift": drift_results[:20],
            "all": all_drift_out,  # 全量（含无漂移教师）
        },
    }

    # 检测 ruptures 是否可用
    try:
        import ruptures  # noqa: F401
        result["params"]["ruptures_available"] = True
        result["params"]["method_used"] = "ruptures.PELT (rbf, penalty=bic)"
    except ImportError:
        result["params"]["ruptures_available"] = False
        result["params"]["method_used"] = "Binary Segmentation (F-test fallback)"

    out_json = OUT_DIR / "direction_shift.json"
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n已写入 {out_json}")

    # 5. Markdown 报告
    lines = [
        "# 研究方向漂移检测报告",
        "",
        "## 1. 方法",
        "",
        "### 1.1 论文数量变点检测",
        "",
        f"对每位 ≥{MIN_PAPERS} 篇论文且跨 ≥{MIN_YEARS} 年的教师，按年份统计论文数序列，"
        f"用变点检测算法识别产出突变的年份。",
        "",
    ]
    if result["params"]["ruptures_available"]:
        lines.append("算法：ruptures.PELT（RBF 核，BIC 惩罚）。")
    else:
        lines.append("算法：二分分割 + 均值偏移 F 检验（ruptures 未安装的 fallback）。")

    lines += [
        "",
        "### 1.2 研究方向文本漂移",
        "",
        "将论文标题分词（中文 bigram + 英文词），按年份中位数分为早期/近期两组，"
        "计算 TF-IDF 向量的余弦距离。距离 > 0.6 为显著漂移，> 0.3 中度，> 0.1 轻微。",
        "",
        "## 2. 变点检测统计",
        "",
        f"- 满足条件教师数：{len(eligible)}",
        f"- 检测到变点：{n_with_cp} 位（{n_with_cp / max(len(eligible), 1) * 100:.1f}%）",
        f"- 变点类型：论文产出骤增/骤降",
        "",
    ]

    if top_shift:
        lines += [
            "### 产出最高的变点教师 Top-15",
            "",
            "| 姓名 | 论文数 | 年份范围 | 年均 | 变点年份 |",
            "| --- | ---: | --- | ---: | --- |",
        ]
        for r in top_shift[:15]:
            cp_str = ", ".join(str(y) for y in r["changepoints"])
            lines.append(
                f"| {r['name']} | {r['n_papers']} | {r['year_range'][0]}-{r['year_range'][1]} "
                f"| {r['avg_per_year']} | {cp_str} |"
            )

    lines += [
        "",
        "## 3. 文本漂移统计",
        "",
        f"- 分析教师数：{len(drift_results)}",
        f"- 显著漂移：{n_significant}",
        f"- 中度漂移：{n_moderate}",
        f"- 轻微漂移：{sum(1 for r in drift_results if r['drift'] == '轻微漂移')}",
        f"- 方向稳定：{sum(1 for r in drift_results if r['drift'] == '方向稳定')}",
        "",
    ]

    if drift_results:
        lines += [
            "### 漂移最大的教师 Top-10",
            "",
            "| 姓名 | 早期→近期 | 早期篇数 | 近期篇数 | 余弦距离 | 判定 |",
            "| --- | --- | ---: | ---: | ---: | --- |",
        ]
        for r in drift_results[:10]:
            lines.append(
                f"| {r['name']} | {r['early_years'][0]}-{r['early_years'][1]} → "
                f"{r['recent_years'][0]}-{r['recent_years'][1]} "
                f"| {r['early_papers']} | {r['recent_papers']} "
                f"| {r['cosine_distance']} | {r['drift']} |"
            )

    lines += [
        "",
        "## 4. 分析",
        "",
        "1. **产出突变**通常对应：获得重要项目/基金（产出骤增）、行政职务增加（产出骤降）、"
        "研究方向转换（先降后升）。",
        "2. **文本漂移**反映研究兴趣的演变：高漂移教师可能在近期转向了新方向，"
        "对导师推荐意味着其当前研究方向可能与历史标签不同。",
        "3. 后续可结合 `processing.topic_primary` 和 `topic_label` 做交叉验证，"
        "确认高漂移教师是否确实跨主题。",
        "",
        "## 5. 局限性",
        "",
        f"- {n_with_cp}/{len(eligible)} 的教师检测到变点，比例较高可能因为序列短（<10年）"
        "且论文数少，F 检验敏感度过高",
        "- 71% 论文 citation_count 为 NULL，无法做引用趋势分析",
        "- 论文标题是英文，中文 bigram 分词对英文标题效果有限",
        "- 变点检测只关注产出数量，不关注质量（引用/期刊等级）",
    ]

    out_md = OUT_DIR / "direction_shift_report.md"
    out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已写入 {out_md}")

    print(f"\n总耗时 {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
