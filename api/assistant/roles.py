"""Who is asking: what this person cares about first, how much detail they want, and the next step to offer them.

It only words the answer. It never changes what they may see or do: that is their role and row-level security.
"""

from __future__ import annotations

ROLES = {
    "risk_manager": "a risk manager. Investigations, mitigation, monitoring and what-ifs come first: the risk, why it matters and "
                    "what to do. Offer a what-if, a mitigation plan, tasks or a watch.",
    "executive": "an executive. Answer in at most three short sentences: the business impact and the decision it asks of them. "
                 "No scoring detail unless they ask. Offer the executive brief.",
    "compliance_officer": "a compliance officer. Regulations, sanctions and audit evidence come first: what is required, what is "
                          "open or missing and by when. Offer to check sanctions or compliance gaps, or a compliance task.",
    "analyst": "an analyst. They want the detail: give the figures behind the answer (score, likelihood, impact, counts, dates "
               "and sources) and compare where it helps, in up to eight sentences or a list. Offer a comparison or a deeper look.",
    "system_admin": "a system admin. Source health, integrations, permissions and system activity come first: what failed or "
                    "went quiet and what it affects. Offer to check what is missing or old.",
}  # fmt: skip
VIEW_ONLY = (" Their account is view only for risks and tasks: don't propose a change to either. If the request needs one, do "
             "everything else, then say once that someone with an editor account can do that part.")  # fmt: skip


def view_only(role: str | None, portal_role: str | None) -> bool:
    return role == "viewer" or portal_role == "executive"


def prompt(role: str | None, portal_role: str | None) -> str:
    who = ROLES.get(portal_role or "")
    if not who:
        return ""
    return f"\n\nWHO IS ASKING: {who}" + (VIEW_ONLY if view_only(role, portal_role) else "")
