"""The AI assistant: the dashboard's briefing and chat (contracts README "Assistant").

The engine decides, the assistant explains. Every number in a reply comes from the database
or the engine in the same turn, through the tools in ``tools``; ``grounding`` checks that in
code before anything is saved. The cards a reply carries are built by the server from tool
results, never from the model's text. Groq only words the text (``api.core.groq.chat_tools``).

* ``names``     the display names of the risk categories (one map for the briefing and the chat)
* ``stories``   open stories, levels and the workspace snapshot, from the existing risk queries
* ``tools``     the five read-only tools (``run_scenario`` writes only its own scenario row)
* ``cards``     cards, focus and suggestions, built from tool results
* ``grounding`` the number, id and level-word check
* ``plain``     removes Markdown from the model's text
* ``turn``      one chat turn: the Groq loop under the budget
* ``briefing``  the opening briefing and its cache
"""
