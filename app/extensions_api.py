# -*- coding: utf-8 -*-
"""数据挖掘扩展模块 API。

在数据工坊中展示 9 个扩展脚本的 JSON 报告，支持后台重新运行脚本。
Blueprint url_prefix="/api/extensions"。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

from flask import Blueprint, current_app, jsonify

from .api import ApiError

bp = Blueprint("extensions_api", __name__, url_prefix="/api/extensions")

# ── 模块注册表 ──────────────────────────────────────────────────────────
EXTENSION_MODULES = [
    {
        "id": "entity_resolution",
        "name_zh": "实体消歧",
        "name_en": "Entity Resolution",
        "script": "entity_resolution.py",
        "json_file": "entity_resolution.json",
        "script_args": [],
        "description": "重名教师识别 + 数据质量矛盾检测与修复建议",
    },
    {
        "id": "graph_embeddings",
        "name_zh": "图嵌入分析",
        "name_en": "Graph Embeddings",
        "script": "graph_embeddings.py",
        "json_file": "graph_embeddings.json",
        "script_args": [],
        "description": "Node2Vec 图嵌入 + 中心性异常检测（枢纽/桥梁/孤立）",
    },
    {
        "id": "direction_shift",
        "name_zh": "研究方向漂移",
        "name_en": "Direction Shift",
        "script": "direction_shift_detection.py",
        "json_file": "direction_shift.json",
        "script_args": [],
        "description": "变点检测 + TF-IDF 余弦距离文本漂移",
    },
    {
        "id": "cold_start",
        "name_zh": "冷启动传播",
        "name_en": "Cold Start",
        "script": "cold_start_propagation.py",
        "json_file": "cold_start_propagation.json",
        "script_args": [],
        "description": "合作网络 PageRank 传播，为低分教师补充评分",
    },
    {
        "id": "network_centrality",
        "name_zh": "网络中心性",
        "name_en": "Network Centrality",
        "script": "network_centrality.py",
        "json_file": "network_centrality.json",
        "script_args": [],
        "description": "合作网络度/介数/接近中心性 + 桥接边检测",
    },
    {
        "id": "shap",
        "name_zh": "SHAP 可解释性",
        "name_en": "SHAP Explainability",
        "script": "shap_explainability.py",
        "json_file": "shap_explainability.json",
        "script_args": [],
        "description": "LTR 模型 SHAP 特征重要性与局部解释",
    },
    {
        "id": "pca",
        "name_zh": "PCA 可视化",
        "name_en": "PCA Visualization",
        "script": "pca_visualization.py",
        "json_file": "pca_visualization.json",
        "script_args": [],
        "description": "教师画像主成分分解与方差解释率",
    },
    {
        "id": "anomaly_detection",
        "name_zh": "异常检测",
        "name_en": "Anomaly Detection",
        "script": "teacher_analytics.py",
        "json_file": "ext_anomalies.json",
        "script_args": ["--anomaly"],
        "description": "IsolationForest 教师画像异常检测",
    },
    {
        "id": "kg_search",
        "name_zh": "知识图谱搜索",
        "name_en": "KG Search",
        "script": "knowledge_graph_search.py",
        "json_file": "kg_search_results.json",
        "script_args": [],
        "description": "知识图谱多跳扩展 + BM25F + 主题模型三路融合检索",
    },
]

_MODULE_INDEX = {m["id"]: m for m in EXTENSION_MODULES}

# ── 内存运行状态 ────────────────────────────────────────────────────────
_run_state: dict[str, dict] = {}

# ── 辅助函数 ────────────────────────────────────────────────────────────

def _extensions_dir() -> Path:
    return Path(current_app.config["EXTENSIONS_DIR"])


def _scripts_dir() -> Path:
    root = Path(current_app.config["BASE_DIR"])
    return root / "scripts"


def _venv_python() -> Path:
    root = Path(current_app.config["BASE_DIR"])
    candidates = [
        root / ".venv" / "Scripts" / "python.exe",
        root / ".venv" / "bin" / "python",
    ]
    for c in candidates:
        if c.exists():
            return c
    return Path(sys.executable)


def _read_json(module_id: str):
    meta = _MODULE_INDEX.get(module_id)
    if not meta:
        return None
    path = _extensions_dir() / meta["json_file"]
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None


def _extract_metrics(module_id: str, data) -> list:
    """为每个模块提取 2-4 个摘要指标 [label, value, note, cls]。"""
    if data is None:
        return []

    if module_id == "entity_resolution":
        n_collisions = len(data.get("name_collisions", []))
        q = data.get("quality_issues", {})
        total_issues = sum(v.get("count", 0) for v in q.values() if isinstance(v, dict))
        return [
            ["重名组", str(n_collisions), "", "warn" if n_collisions > 0 else ""],
            ["质量问题", str(total_issues), f"{len(q)} 类", "danger" if total_issues > 50 else ""],
        ]

    if module_id == "graph_embeddings":
        emb = data.get("embedding", {})
        anom = data.get("anomalies", {})
        n_anom = sum(len(anom.get(k, [])) for k in ("hub", "bridge", "influencer", "isolated"))
        return [
            ["节点", str(emb.get("n_nodes", 0)), "", "accent"],
            ["维度", str(emb.get("dim", 0)), emb.get("method", ""), ""],
            ["异常教师", str(n_anom), "hub+bridge+isolated", "warn" if n_anom > 0 else ""],
        ]

    if module_id == "direction_shift":
        cp = data.get("changepoints", {})
        top = cp.get("top_shift", [])
        return [
            ["符合条件教师", str(cp.get("total_eligible", 0)), "", ""],
            ["有变点", str(cp.get("with_changepoint", 0)), "", "warn"],
            ["Top 漂移", str(len(top)), "", "accent"],
        ]

    if module_id == "cold_start":
        params = data.get("params", {})
        teachers = data.get("cold_start_teachers", [])
        n_with = params.get("n_with_collab", 0)
        return [
            ["冷启动教师", str(params.get("n_cold_start", 0)), "论文<3篇", "warn"],
            ["有合作者", str(n_with), f"占比 {n_with / max(params.get('n_cold_start', 1), 1):.0%}", ""],
            ["最大提升", f"+{max((t.get('delta', 0) for t in teachers), default=0):.1f}", "传播评分", "accent"],
        ]

    if module_id == "network_centrality":
        g = data.get("graph", {})
        return [
            ["节点", str(g.get("nodes", 0)), "", "accent"],
            ["边", str(g.get("edges", 0)), "", ""],
            ["密度", f"{g.get('density', 0):.4f}", "", ""],
            ["连通分量", str(g.get("connected_components", 0)), "", "warn"],
        ]

    if module_id == "shap":
        fi = data.get("feature_importance", [])
        n_local = len(data.get("local_explanations", []))
        return [
            ["特征数", str(len(fi)), "", "accent"],
            ["样本", str(data.get("n_samples", 0)), "", ""],
            ["局部解释", str(n_local), "查询", ""],
        ]

    if module_id == "pca":
        evr = data.get("explained_variance_ratio", [])
        cum = data.get("cumulative_variance_ratio", [])
        return [
            ["样本", str(data.get("n_samples", 0)), "", "accent"],
            ["特征", str(data.get("n_features", 0)), ", ".join(data.get("feature_names", [])[:3]), ""],
            ["前2主成分方差", f"{(cum[1] if len(cum) > 1 else 0) * 100:.1f}%", "", ""],
        ]

    if module_id == "anomaly_detection":
        items = data if isinstance(data, list) else data.get("items", [])
        return [
            ["异常教师", str(len(items)), "", "danger"],
            ["模型", "IsolationForest", "", "accent"],
        ]

    if module_id == "kg_search":
        kg = data.get("kg", {})
        queries = data.get("per_query", [])
        # 计算 hybrid_3 的平均 NDCG@10
        ndcgs = [q.get("hybrid_3", {}).get("ndcg10", 0) for q in queries if q.get("hybrid_3")]
        avg_ndcg = sum(ndcgs) / len(ndcgs) if ndcgs else 0
        return [
            ["查询数", str(len(queries)), "", "accent"],
            ["最大跳数", str(kg.get("max_hops", 0)), "", ""],
            ["平均 NDCG@10", f"{avg_ndcg:.3f}", "三路融合", "accent"],
        ]

    return []


# ── 路由 ────────────────────────────────────────────────────────────────

@bp.get("")
def list_extensions():
    items = []
    for meta in EXTENSION_MODULES:
        mid = meta["id"]
        data = _read_json(mid)
        has_data = data is not None
        json_path = _extensions_dir() / meta["json_file"]
        last_modified = None
        if json_path.exists():
            last_modified = time.strftime(
                "%Y-%m-%d %H:%M", time.localtime(json_path.stat().st_mtime)
            )
        run = _run_state.get(mid, {})
        items.append({
            "id": mid,
            "name_zh": meta["name_zh"],
            "name_en": meta["name_en"],
            "description": meta["description"],
            "has_data": has_data,
            "last_modified": last_modified,
            "run_status": run.get("status", "idle"),
            "run_error": run.get("error"),
            "metrics": _extract_metrics(mid, data),
        })
    return jsonify({"ok": True, "items": items})


@bp.get("/<module_id>")
def get_extension(module_id: str):
    if module_id not in _MODULE_INDEX:
        raise ApiError(f"未知模块: {module_id}", status=404, code="unknown_extension")
    data = _read_json(module_id)
    return jsonify({"ok": True, "data": data, "has_data": data is not None})


@bp.post("/<module_id>/run")
def run_extension(module_id: str):
    meta = _MODULE_INDEX.get(module_id)
    if not meta:
        raise ApiError(f"未知模块: {module_id}", status=404, code="unknown_extension")

    state = _run_state.get(module_id, {})
    if state.get("status") == "running" and state.get("proc") is not None:
        proc = state["proc"]
        if proc.poll() is None:
            raise ApiError("该模块正在运行中，请等待完成", status=409, code="already_running")

    script_path = _scripts_dir() / meta["script"]
    if not script_path.exists():
        raise ApiError(f"脚本不存在: {meta['script']}", status=500, code="script_not_found")

    python = _venv_python()
    cmd = [str(python), str(script_path)] + meta["script_args"]
    project_root = Path(current_app.config["BASE_DIR"])

    def _worker():
        _run_state[module_id] = {
            "status": "running",
            "started_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "finished_at": None,
            "error": None,
            "proc": None,
        }
        try:
            flags = 0
            if os.name == "nt":
                flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                cwd=str(project_root),
                creationflags=flags,
            )
            _run_state[module_id]["proc"] = proc
            stdout, stderr = proc.communicate(timeout=300)
            if proc.returncode == 0:
                _run_state[module_id]["status"] = "done"
            else:
                _run_state[module_id]["status"] = "error"
                err_text = stderr.decode("utf-8", errors="replace")
                _run_state[module_id]["error"] = err_text[-500:] if err_text else f"退出码 {proc.returncode}"
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            _run_state[module_id]["status"] = "error"
            _run_state[module_id]["error"] = "脚本超时（5 分钟）"
        except Exception as exc:
            _run_state[module_id]["status"] = "error"
            _run_state[module_id]["error"] = str(exc)[:500]
        _run_state[module_id]["finished_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        _run_state[module_id]["proc"] = None

    threading.Thread(target=_worker, daemon=True).start()
    return jsonify({"ok": True, "id": module_id, "status": "running"})


@bp.get("/<module_id>/status")
def extension_status(module_id: str):
    if module_id not in _MODULE_INDEX:
        raise ApiError(f"未知模块: {module_id}", status=404, code="unknown_extension")
    state = _run_state.get(module_id, {})
    return jsonify({
        "ok": True,
        "id": module_id,
        "status": state.get("status", "idle"),
        "error": state.get("error"),
        "started_at": state.get("started_at"),
        "finished_at": state.get("finished_at"),
    })
