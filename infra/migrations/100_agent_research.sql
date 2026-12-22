-- 100: one more kind of document, the research report (api/agent/research.py). Only the list of allowed kinds widens.

ALTER TABLE biz.agent_documents DROP CONSTRAINT agent_documents_kind_check;
ALTER TABLE biz.agent_documents ADD CONSTRAINT agent_documents_kind_check CHECK (kind IN (
    'executive_brief', 'board_deck', 'risk_register', 'supplier_report', 'mitigation_plan', 'compliance_report',
    'scenario_report', 'continuity_plan', 'incident_playbook', 'supplier_comparison', 'financial_exposure',
    'research_report'));
