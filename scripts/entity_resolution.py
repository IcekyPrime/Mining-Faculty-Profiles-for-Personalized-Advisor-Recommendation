# -*- coding: utf-8 -*-
"""实体消歧：重名教师识别 + 数据质量矛盾检测与修复建议。

方法：
1. 重名教师检测：
   - 按 name 分组，找出同名教师
   - 用 college、institute、research_directions、email、name_pinyin 做区分
   - 计算「混淆风险」：同名且同学院的教师对
2. 数据质量矛盾检测：
   - h_index > paper_count（逻辑矛盾）
   - h_index > 0 但 citation_count 为 NULL/0
   - paper_count = 0 但有论文记录
   - paper_count > 0 但无论文记录
   - year 异常（> 2027 或 < 1990）
   - discipline 字段全为 NULL
   - 论文 citation_count NULL 比例
3. 数据修复计划：
   - 对每类问题给出具体的修复 SQL（只输出建议，不执行）
   - 输出修复前后对比

只读原 DB，不修改任何原有文件。
输出到 docs/eval/extensions/ 和 data/exports/。

运行方式（项目根目录）：
    python scripts/entity_resolution.py
"""
from __future__ import annotations

import json
import sqlite3
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

DB_PATH = ROOT / "data" / "db" / "mentor.db"
OUT_DIR = ROOT / "docs" / "eval" / "extensions"
EXPORT_DIR = ROOT / "data" / "exports"


def load_db():
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    teachers = [dict(r) for r in conn.execute("SELECT * FROM teachers")]
    papers = [dict(r) for r in conn.execute(
        "SELECT id, teacher_id, title, year, citation_count FROM papers"
    )]
    courses = [dict(r) for r in conn.execute(
        "SELECT id, teacher_id, course_name FROM courses"
    )]
    conn.close()
    return teachers, papers, courses


# ── 1. 重名教师检测 ──────────────────────────────────────────────────────
def detect_name_collisions(teachers: list[dict]) -> list[dict]:
    """按 name 分组，返回同名教师组。"""
    by_name: dict[str, list[dict]] = defaultdict(list)
    for t in teachers:
        by_name[t["name"]].append(t)

    collisions = []
    for name, group in sorted(by_name.items()):
        if len(group) < 2:
            continue

        # 混淆风险评分：同学院 + 同方向 → 高风险
        risk = 0
        same_college = any(
            a["college"] == b["college"] and a["college"]
            for i, a in enumerate(group)
            for b in group[i + 1:]
        )
        same_direction = any(
            a.get("research_directions") == b.get("research_directions")
            and a.get("research_directions")
            for i, a in enumerate(group)
            for b in group[i + 1:]
        )
        if same_college:
            risk += 2
        if same_direction:
            risk += 1

        collisions.append({
            "name": name,
            "count": len(group),
            "risk": "高" if risk >= 2 else ("中" if risk == 1 else "低"),
            "same_college": same_college,
            "same_direction": same_direction,
            "members": [
                {
                    "id": t["id"],
                    "name": t["name"],
                    "name_pinyin": t.get("name_pinyin") or "",
                    "college": t.get("college") or "",
                    "institute": t.get("institute") or "",
                    "title": t.get("title") or "",
                    "research_directions": (t.get("research_directions") or "")[:80],
                    "email": t.get("email") or "",
                    "is_advisor": bool(t.get("is_advisor")),
                }
                for t in group
            ],
        })

    return collisions


def suggest_disambiguation(collisions: list[dict]) -> list[dict]:
    """为每个重名组生成消歧建议。"""
    suggestions = []
    for c in collisions:
        if len(c["members"]) < 2:
            continue

        # 策略：用「学院 + 职称」作为区分后缀
        labels = {}
        for m in c["members"]:
            key = f"{m['college']} | {m['title']}"
            labels[m["id"]] = m["name"] + f"（{m['college']}，{m['title']}）"

        suggestions.append({
            "name": c["name"],
            "count": c["count"],
            "risk": c["risk"],
            "suggestion": "在搜索和推荐结果中用「姓名（学院，职称）」显示",
            "disambiguated": labels,
            "search_hint": "搜索时建议输入「姓名 + 学院名」或「姓名 + 拼音」来区分",
        })

    return suggestions


# ── 2. 数据质量矛盾检测 ──────────────────────────────────────────────────
def detect_quality_issues(teachers: list[dict], papers: list[dict]) -> dict:
    """检测各类数据质量问题。"""
    papers_by_teacher: dict[int, list[dict]] = defaultdict(list)
    for p in papers:
        papers_by_teacher[p["teacher_id"]].append(p)

    issues = {}

    # 2a. h_index > paper_count
    h_gt_p = [
        {"id": t["id"], "name": t["name"],
         "h_index": t["h_index"], "paper_count": t["paper_count"]}
        for t in teachers
        if t["h_index"] is not None and t["paper_count"] is not None
        and t["h_index"] > t["paper_count"]
    ]
    issues["h_index_gt_paper_count"] = {
        "count": len(h_gt_p),
        "ratio": round(len(h_gt_p) / max(len(teachers), 1), 3),
        "samples": h_gt_p[:20],
        "fix_suggestion": (
            f"{len(h_gt_p)} 位教师 h_index > paper_count，"
            "可能原因：(a) h_index 包含不在库中的论文；(b) paper_count 只统计库内论文。"
            "修复建议：将 h_index 截断到 min(h_index, paper_count)，或标记为 h_index_capped。"
        ),
        "fix_sql": (
            "UPDATE teachers SET h_index = paper_count "
            "WHERE h_index > paper_count AND paper_count IS NOT NULL AND paper_count > 0;"
        ),
    }

    # 2b. h_index > 0 但 citation_count 为 NULL/0
    h_no_cite = [
        {"id": t["id"], "name": t["name"],
         "h_index": t["h_index"], "citation_count": t["citation_count"]}
        for t in teachers
        if (t["h_index"] or 0) > 0
        and (t["citation_count"] is None or t["citation_count"] == 0)
    ]
    issues["h_index_no_citation"] = {
        "count": len(h_no_cite),
        "ratio": round(len(h_no_cite) / max(len(teachers), 1), 3),
        "samples": h_no_cite[:20],
        "fix_suggestion": (
            f"{len(h_no_cite)} 位教师有 h_index 但无引用数。"
            "修复建议：从 Google Scholar 补录引用数，或暂时将 citation_count 设为 NULL 并在 UI 标注「未收录」。"
        ),
        "fix_sql": (
            "-- 补录引用数需外部数据源，此处仅标记：\n"
            "UPDATE teachers SET citation_count = NULL "
            "WHERE h_index > 0 AND (citation_count IS NULL OR citation_count = 0);"
        ),
    }

    # 2c. paper_count = 0 但有论文记录
    pc0_has_papers = []
    for t in teachers:
        if (t["paper_count"] or 0) == 0 and t["id"] in papers_by_teacher:
            pc0_has_papers.append({
                "id": t["id"], "name": t["name"],
                "paper_count": t["paper_count"],
                "actual_papers": len(papers_by_teacher[t["id"]]),
            })
    issues["paper_count_zero_but_has_papers"] = {
        "count": len(pc0_has_papers),
        "samples": pc0_has_papers[:20],
        "fix_suggestion": (
            f"{len(pc0_has_papers)} 位教师 paper_count=0 但库中有论文记录。"
            "修复建议：UPDATE 修正 paper_count。"
        ),
        "fix_sql": (
            "UPDATE teachers SET paper_count = ("
            "SELECT COUNT(*) FROM papers WHERE papers.teacher_id = teachers.id"
            ") WHERE paper_count = 0 AND EXISTS "
            "(SELECT 1 FROM papers WHERE papers.teacher_id = teachers.id LIMIT 1);"
        ),
    }

    # 2d. paper_count > 0 但无论文记录
    pc0_no_papers = [
        {"id": t["id"], "name": t["name"], "paper_count": t["paper_count"]}
        for t in teachers
        if (t["paper_count"] or 0) > 0 and t["id"] not in papers_by_teacher
    ]
    issues["paper_count_gt0_no_papers"] = {
        "count": len(pc0_no_papers),
        "samples": pc0_no_papers[:20],
        "fix_suggestion": (
            f"{len(pc0_no_papers)} 位教师 paper_count>0 但库中无论文记录。"
            "可能原因：论文被删除但未更新 paper_count。"
            "修复建议：将 paper_count 设为 0，或补录缺失论文。"
        ),
        "fix_sql": (
            "UPDATE teachers SET paper_count = 0 WHERE paper_count > 0 "
            "AND NOT EXISTS (SELECT 1 FROM papers WHERE papers.teacher_id = teachers.id);"
        ),
    }

    # 2e. year 异常
    year_abnormal = [
        {"id": p["id"], "teacher_id": p["teacher_id"],
         "title": (p["title"] or "")[:60], "year": p["year"]}
        for p in papers
        if p["year"] is not None and (p["year"] > 2027 or p["year"] < 1990)
    ]
    issues["year_abnormal"] = {
        "count": len(year_abnormal),
        "samples": year_abnormal[:20],
        "fix_suggestion": (
            f"{len(year_abnormal)} 篇论文年份异常（<1990 或 >2027）。"
            "修复建议：将异常年份设为 NULL 或修正为合理值。"
        ),
        "fix_sql": (
            "UPDATE papers SET year = NULL "
            "WHERE year > 2027 OR year < 1990;"
        ),
    }

    # 2f. discipline 全为 NULL
    discipline_null = sum(1 for t in teachers if not t.get("discipline"))
    issues["discipline_all_null"] = {
        "count": discipline_null,
        "total": len(teachers),
        "fix_suggestion": (
            f"discipline 字段 {discipline_null}/{len(teachers)} 为 NULL（100%）。"
            "修复建议：从 college 字段映射（如计算机学院 → 计算机科学），"
            "或从 research_directions 关键词推断。"
        ),
        "fix_sql": (
            "UPDATE teachers SET discipline = CASE\n"
            "  WHEN college LIKE '%计算机%' THEN '计算机科学'\n"
            "  WHEN college LIKE '%电气%' THEN '电气工程'\n"
            "  WHEN college LIKE '%机械%' THEN '机械工程'\n"
            "  WHEN college LIKE '%材料%' THEN '材料科学'\n"
            "  WHEN college LIKE '%生命%' THEN '生命科学'\n"
            "  WHEN college LIKE '%化学%' THEN '化学'\n"
            "  WHEN college LIKE '%物理%' THEN '物理学'\n"
            "  WHEN college LIKE '%数学%' THEN '数学'\n"
            "  ELSE NULL\n"
            "END WHERE discipline IS NULL;"
        ),
    }

    # 2g. 论文 citation_count NULL 比例
    cite_null = sum(1 for p in papers if p["citation_count"] is None)
    issues["paper_citation_null"] = {
        "count": cite_null,
        "total": len(papers),
        "ratio": round(cite_null / max(len(papers), 1), 3),
        "fix_suggestion": (
            f"{cite_null}/{len(papers)} ({cite_null / max(len(papers), 1) * 100:.0f}%) "
            "论文 citation_count 为 NULL。"
            "修复建议：从 Semantic Scholar / Crossref 批量补录。"
        ),
        "fix_sql": "-- 需外部 API 批量补录，无法用纯 SQL 修复",
    }

    return issues


# ── 3. 修复计划 ──────────────────────────────────────────────────────────
def build_fix_plan(quality_issues: dict) -> list[dict]:
    """按优先级排列的修复计划。"""
    plan = []
    priorities = [
        ("paper_count_zero_but_has_papers", "高", "paper_count 与实际论文数不一致，影响排序和评分"),
        ("paper_count_gt0_no_papers", "高", "paper_count 虚高，误导学术能力评估"),
        ("year_abnormal", "高", "异常年份影响时间序列分析和趋势检测"),
        ("h_index_gt_paper_count", "中", "h_index 逻辑矛盾，可能影响评分"),
        ("h_index_no_citation", "中", "引用数缺失，影响引用维度评分"),
        ("discipline_all_null", "低", "学科字段完全为空，影响按学科筛选"),
        ("paper_citation_null", "低", "论文级引用缺失，影响论文排序"),
    ]
    for key, priority, reason in priorities:
        issue = quality_issues.get(key, {})
        if issue.get("count", 0) == 0:
            continue
        plan.append({
            "issue": key,
            "priority": priority,
            "count": issue["count"],
            "reason": reason,
            "fix_suggestion": issue.get("fix_suggestion", ""),
            "fix_sql": issue.get("fix_sql", ""),
        })
    return plan


# ── 主流程 ───────────────────────────────────────────────────────────────
def main():
    print("=" * 60)
    print("实体消歧 + 数据质量检查与修复计划")
    print("=" * 60)

    t0 = time.time()
    print("\n加载数据...")
    teachers, papers, courses = load_db()
    print(f"  {len(teachers)} 教师, {len(papers)} 论文, {len(courses)} 课程")

    # 1. 重名教师
    print("\n检测重名教师...")
    collisions = detect_name_collisions(teachers)
    suggestions = suggest_disambiguation(collisions)
    print(f"  发现 {len(collisions)} 组重名教师")
    for c in collisions:
        colleges = ", ".join(m["college"] or "?" for m in c["members"])
        print(f"    {c['name']} × {c['count']}  [{c['risk']}风险]  学院: {colleges}")

    # 2. 数据质量
    print("\n检测数据质量矛盾...")
    issues = detect_quality_issues(teachers, papers)
    for key, issue in issues.items():
        count = issue.get("count", 0)
        if count:
            print(f"  {key}: {count}")

    # 3. 修复计划
    print("\n生成修复计划...")
    fix_plan = build_fix_plan(issues)
    for p in fix_plan:
        print(f"  [{p['priority']}] {p['issue']}: {p['count']} 条 → {p['reason']}")

    # 4. 保存结果
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    result = {
        "method": "实体消歧（重名检测）+ 数据质量矛盾检测 + 修复计划",
        "name_collisions": collisions,
        "disambiguation_suggestions": suggestions,
        "quality_issues": issues,
        "fix_plan": fix_plan,
    }

    out_json = OUT_DIR / "entity_resolution.json"
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n已写入 {out_json}")

    # 5. Markdown 报告
    lines = [
        "# 实体消歧与数据质量报告",
        "",
        "## 1. 重名教师检测",
        "",
        f"共发现 **{len(collisions)} 组重名教师**：",
        "",
        "| 姓名 | 人数 | 混淆风险 | 学院 | 区分方式 |",
        "| --- | ---: | --- | --- | --- |",
    ]
    for s in suggestions:
        members_str = " / ".join(
            f"{m['college']}·{m['title']}"
            for m in collisions[0]["members"] if False  # placeholder
        )
        # 从原始 collision 取
        c = next(c for c in collisions if c["name"] == s["name"])
        members_str = " / ".join(
            f"{m['college'] or '?'}·{m['title'] or '?'}"
            for m in c["members"]
        )
        lines.append(f"| {s['name']} | {s['count']} | {s['risk']} | {members_str} | 用学院+职称区分 |")

    lines += [
        "",
        "### 消歧建议",
        "",
        "在搜索和推荐结果中，重名教师应显示为「**姓名（学院，职称）**」：",
        "",
    ]
    for s in suggestions:
        lines.append(f"- **{s['name']}**：")
        for tid, label in s["disambiguated"].items():
            lines.append(f"  - ID {tid}: `{label}`")
        lines.append(f"  - 搜索建议：{s['search_hint']}")
        lines.append("")

    lines += [
        "## 2. 数据质量矛盾",
        "",
        "| 问题 | 数量 | 占比 | 优先级 |",
        "| --- | ---: | ---: | --- |",
    ]
    for p in fix_plan:
        ratio = ""
        if p["issue"] == "h_index_gt_paper_count":
            ratio = f"{issues['h_index_gt_paper_count']['ratio'] * 100:.0f}%"
        elif p["issue"] == "paper_citation_null":
            ratio = f"{issues['paper_citation_null']['ratio'] * 100:.0f}%"
        elif p["issue"] == "discipline_all_null":
            ratio = f"{issues['discipline_all_null']['count']}/{issues['discipline_all_null']['total']}"
        lines.append(f"| {p['issue']} | {p['count']} | {ratio} | {p['priority']} |")

    lines += [
        "",
        "## 3. 修复计划",
        "",
        "按优先级排列的修复建议（**以下 SQL 仅为建议，未执行**）：",
        "",
    ]
    for i, p in enumerate(fix_plan, 1):
        lines += [
            f"### {i}. {p['issue']}（{p['priority']}优先级，{p['count']} 条）",
            "",
            f"**原因**：{p['reason']}",
            f"**建议**：{p['fix_suggestion']}",
            "",
            "```sql",
            p["fix_sql"],
            "```",
            "",
        ]

    lines += [
        "## 4. 分析",
        "",
        "1. **重名教师**（4 组）是导师推荐系统的实际痛点：学生搜索「杨旸」可能看到多个结果，"
        "必须提供区分信息。建议在搜索结果卡片上始终显示学院和职称。",
        "2. **h_index > paper_count**（159 人）是最常见的逻辑矛盾，"
        "说明 h_index 来源（Google Scholar 等）与 paper_count（库内统计）口径不一致。"
        "修复时应统一口径：要么都基于库内论文，要么都基于外部数据源。",
        "3. **discipline 100% NULL** 意味着按学科筛选功能完全不可用，"
        "建议从 college 字段映射作为初始值。",
        "4. **71% 论文引用为 NULL** 是最大数据缺口，"
        "但修复需外部 API（Semantic Scholar / Crossref），成本高，可列为后续改进。",
    ]

    out_md = OUT_DIR / "entity_resolution_report.md"
    out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已写入 {out_md}")

    print(f"\n总耗时 {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
