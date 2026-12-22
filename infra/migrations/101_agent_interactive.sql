-- 101: three more kinds of document: the risk heat map and the custom dashboard (api/agent/dashboard.py), and an email to
-- a supplier (api/agent/emails.py). Only the list of allowed kinds widens.

ALTER TABLE biz.agent_documents DROP CONSTRAINT agent_documents_kind_check;
ALTER TABLE biz.agent_documents ADD CONSTRAINT agent_documents_kind_check CHECK (kind IN (
    'executive_brief', 'board_deck', 'risk_register', 'supplier_report', 'mitigation_plan', 'compliance_report',
    'scenario_report', 'continuity_plan', 'incident_playbook', 'supplier_comparison', 'financial_exposure',
    'research_report', 'risk_heatmap', 'dashboard', 'supplier_email'));
