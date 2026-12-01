import networkx as nx
import numpy as np
import pytest

from scripts.cold_start_propagation import propagate_scores
from scripts.direction_shift_detection import detect_changepoints
from scripts.knowledge_graph_search import KnowledgeGraph
from scripts.recommendation_extensions import extract_features, tokenize
from scripts.shap_explainability import build_full_explanation_matrix
from scripts.teacher_analytics import rank_array


def test_multi_hop_uses_hop_and_path_decay():
    graph = KnowledgeGraph.__new__(KnowledgeGraph)
    graph.edges = {
        ("teacher", 1): {("topic", 1): 1.0, ("topic", 2): 1.0, ("topic", 3): 1.0},
        ("topic", 1): {("teacher", 1): 1.0, ("teacher", 2): 1.0},
        ("topic", 2): {("teacher", 1): 1.0},
        ("topic", 3): {("teacher", 1): 1.0},
        ("teacher", 2): {("topic", 1): 1.0},
    }
    one_hop = graph.multi_hop([("teacher", 1)], max_hops=1, decay=0.5)
    assert [one_hop[("topic", i)] for i in (1, 2, 3)] == [0.5, 0.5, 0.5]
    two_hops = graph.multi_hop([("teacher", 1)], max_hops=2, decay=0.5)
    assert two_hops[("teacher", 2)] == pytest.approx(0.25)


def test_binary_segmentation_detects_one_real_step():
    assert detect_changepoints([0.0] * 10 + [10.0] * 10) == [10]
    assert detect_changepoints([2.0] * 20) == []


def test_cold_start_propagation_preserves_negative_changes():
    graph = nx.Graph()
    graph.add_edge(1, 2, weight=1.0)
    result = propagate_scores(graph, {1: 0.0, 2: 100.0}, max_hops=2)
    assert result[1] > 0
    assert result[2] < 100


def test_rank_array_uses_average_ranks_for_ties():
    assert rank_array(np.array([1.0, 1.0, 0.0])).tolist() == [1.5, 1.5, 3.0]


def test_ltr_keyword_overlap_is_not_normalized_twice():
    query = "机器学习"
    record = {"item": {"id": 1, "keywords": [query], "research_directions": "", "institute": ""}}
    stats = {"max_h": 1, "max_cite": 1, "max_paper": 1, "max_score": 1, "max_teaching": 1}
    features = extract_features(query, record, {}, {}, set(tokenize(query)), stats)
    assert features[3] == pytest.approx(1.0)


def test_full_shap_leaves_unmatched_bm25_rank_at_zero():
    records = [
        {"item": {"id": 1, "name": "甲", "research_directions": "数据库"}},
        {"item": {"id": 2, "name": "乙", "research_directions": "机器学习"}},
    ]

    class Index:
        def scores(self, _query):
            return {2: 1.0}

    stats = {"max_h": 1, "max_cite": 1, "max_paper": 1, "max_score": 1, "max_teaching": 1}
    matrix, _, _ = build_full_explanation_matrix(
        [{"query": "机器学习"}], records, Index(), stats
    )
    assert matrix[0, 1] == 0
    assert matrix[1, 1] == pytest.approx(0.5)
