"""The tools each part of the Agent adds to the assistant, in the order the model sees them. A part keeps its ``KIT`` beside
its own code; ``tools.py`` puts them together with its own and ``proposals.py`` carries out what they proposed."""

from __future__ import annotations

from api.agent import kit_interactive, kit_jobs, kit_lookups, kit_make, kit_research, kit_team, kit_workspace
from api.agent.toolbase import Kit

ALL: tuple[Kit, ...] = (kit_lookups.KIT, kit_jobs.KIT, kit_make.KIT, kit_interactive.KIT, kit_workspace.KIT, kit_team.KIT, kit_research.KIT)
