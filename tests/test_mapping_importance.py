"""The sheet facts engine 1.4.0 weighs (what a supplier makes, whether it is the only source,
its next delivery) and the importance the AI suggests for suppliers left unrated. Test rows only."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.core import importance, mapping
from api.core.groq import GroqUnavailable

HEADER = "Supplier,Country,What they make,Only supplier,Annual spend (USD),Next delivery due,Next delivery value (USD),Via"
ROW = "Formosa Microcircuits,Taiwan,Microcontrollers,Yes,4200000,23 Dec 2026,380000,Bab el-Mandeb"


def rows(*lines: str) -> list[mapping.RawRow]:
    cols = HEADER.split(",")
    return [mapping.RawRow(i + 2, None, dict(zip(cols, line.split(",")))) for i, line in enumerate(lines or [ROW])]


@pytest.mark.parametrize("value, iso", [
    ("2026-12-23", "2026-12-23"), ("23 Dec 2026", "2026-12-23"), ("Dec 23, 2026", "2026-12-23"),
    ("12/23/2026", "2026-12-23"), ("23/12/2026", "2026-12-23"), ("next week", None), ("2026-13-40", None),
])  # fmt: skip
def test_delivery_dates_read_in_the_usual_forms(value, iso):
    assert mapping._date(value) == iso


def test_the_heuristics_map_the_new_columns():
    spec = mapping.heuristic_suggest([{"name": h, "samples": []} for h in HEADER.split(",")])
    got = {c["column"]: c["field"] for c in spec["columns"]}
    assert got["What they make"] == "makes"
    assert got["Only supplier"] == "sole_source"
    assert got["Next delivery due"] == "next_delivery_due"
    assert got["Next delivery value (USD)"] == "next_delivery_value"
    assert got["Via"] == "via_chokepoints"


def test_via_padding_is_not_a_word_separator(monkeypatch):
    headers = ["Supplier", "Via", "Key material"]
    cols = [{"name": h, "samples": []} for h in headers]
    suggestion = {"entity_kind": "supplier", "columns": [
        {"column": "Supplier", "field": "name"},
        {"column": "Via", "field": "via_chokepoints", "split": "; "},
        {"column": "Key material", "field": "ignore"},
    ]}
    monkeypatch.setattr(mapping, "chat_json", lambda *_: suggestion)
    spec, _ = mapping.suggest(SimpleNamespace(groq_mapping_model="test"), cols)
    assert spec["columns"][1]["split"] == ";"
    assert spec["columns"][2]["field"] == "commodity"
    spec["columns"][1]["split"] = "; "  # already saved by an earlier client
    row = mapping.RawRow(2, None, {"Supplier": "Example", "Via": "Strait of Hormuz; Bab el-Mandeb"})
    known = {"Strait of Hormuz": "hormuz", "Bab el-Mandeb": "bab"}
    result = mapping.apply(spec, [row], chokepoints=known.get)
    assert not result.problems
    assert result.entities[0].attrs["chokepoints"] == ["hormuz", "bab"]


def test_apply_stores_them_on_the_supplier():
    spec = mapping.heuristic_suggest([{"name": h, "samples": []} for h in HEADER.split(",")])
    res = mapping.apply(spec, rows(), chokepoints=lambda v: "bab_el_mandeb" if "mandeb" in v.lower() else None)
    [e] = res.entities
    assert e.attrs["makes"] == "Microcontrollers"
    assert e.attrs["sole_source"] is True
    assert e.attrs["next_delivery_due"] == "2026-12-23"
    assert e.attrs["next_delivery_value"] == 380000.0
    assert e.attrs["next_delivery_currency"] == "USD"
    assert not res.problems


def _row(name: str, crit: str | None = None, makes: str = "chips", sole: bool | None = True):
    return SimpleNamespace(kind="supplier", name=name, row_key=f"row:{name}", criticality=crit, hs_codes=["8542"],
                           commodities=[], countries=["TWN"], attrs={"makes": makes, "sole_source": sole})  # fmt: skip


def test_the_ai_rates_only_unrated_suppliers_and_reuses_an_unchanged_rating(monkeypatch):
    sent: list[list[str]] = []

    def fake(settings, model, messages):
        import json

        payload = json.loads(messages[1]["content"])["suppliers"]
        sent.append([p["name"] for p in payload])
        return {"ratings": [{"id": p["id"], "level": "critical", "why": "Only source of a key part"} for p in payload]}

    monkeypatch.setattr(importance, "chat_json", fake)
    settings = SimpleNamespace(groq_mapping_model="m")
    rated, unrated = _row("Set by a person", crit="low"), _row("Left blank")
    assert importance.suggest(settings, [rated, unrated], {}) == 1
    assert sent == [["Left blank"]]
    assert "importance_ai" not in rated.attrs
    assert unrated.attrs["importance_ai"]["level"] == "critical"

    again = _row("Left blank")
    assert importance.suggest(settings, [again], {again.row_key: unrated.attrs["importance_ai"]}) == 0
    assert len(sent) == 1 and again.attrs["importance_ai"]["level"] == "critical"

    changed = _row("Left blank", makes="packaging")
    assert importance.suggest(settings, [changed], {changed.row_key: unrated.attrs["importance_ai"]}) == 1
    assert len(sent) == 2


def test_nothing_is_stored_when_the_model_cannot_answer(monkeypatch):
    def down(*_a, **_k):
        raise GroqUnavailable("down")

    monkeypatch.setattr(importance, "chat_json", down)
    e = _row("Left blank")
    assert importance.suggest(SimpleNamespace(groq_mapping_model="m"), [e], {}) == 0
    assert "importance_ai" not in e.attrs


def test_an_answer_outside_the_levels_is_ignored(monkeypatch):
    monkeypatch.setattr(importance, "chat_json", lambda *a, **k: {"ratings": [{"id": "0", "level": "extreme", "why": "x"}]})
    e = _row("Left blank")
    assert importance.suggest(SimpleNamespace(groq_mapping_model="m"), [e], {}) == 0
    assert "importance_ai" not in e.attrs
