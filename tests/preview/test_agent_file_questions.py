from api.agent_documents.questions import find_evidence


def test_returns_literal_quotes_with_locators():
    data = {
        "citations": [
            {"locator": "Page 1", "text": "Supplier: Synthetic."},
            {"locator": "Page 2", "text": "Payment terms: thirty days."},
        ]
    }
    r = find_evidence(data, "What are the payment terms?")
    assert r["status"] == "evidence_found" and r["citations"] == [data["citations"][1]]


def test_absent_evidence_is_not_invented():
    data = {"truncated": True, "citations": [{"locator": "Page 2", "text": "Payment is due in thirty days."}]}
    r = find_evidence(data, "Which shipping port?")
    assert r["status"] == "needs_clarification" and r["citations"] == [] and r["truncated"]
