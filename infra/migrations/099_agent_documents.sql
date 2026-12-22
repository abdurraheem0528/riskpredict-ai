-- 099: four more kinds of document (api/agent/plans.py): the continuity plan, the incident playbook, the supplier
-- comparison and the financial exposure analysis. Only the list of allowed kinds widens.

ALTER TABLE biz.agent_documents DROP CONSTRAINT agent_documents_kind_check;
ALTER TABLE biz.agent_documents ADD CONSTRAINT agent_documents_kind_check CHECK (kind IN (
    'executive_brief', 'board_deck', 'risk_register', 'supplier_report', 'mitigation_plan', 'compliance_report',
    'scenario_report', 'continuity_plan', 'incident_playbook', 'supplier_comparison', 'financial_exposure'));
