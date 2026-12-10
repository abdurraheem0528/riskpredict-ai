"""A first-turn overview needs workspace facts, not a language-model guess."""
import re


def is_overview(question: str) -> bool:
    words = " ".join(re.findall(r"[a-z0-9]+", question.lower().replace("’", "").replace("'", "")))
    return bool(re.fullmatch(
        r"(?:(?:hi|hey|hello) )?(?:(?:im|i am) new(?: here)? )?"
        r"(?:(?:whats|what is) (?:going on|happening)(?: here)?|what am i looking at|"
        r"how does this work|where do i start|(?:im|i am) new here)", words))


def overview(snapshot: dict, has_entities: bool) -> str:
    if snapshot["top_stories"]:
        lead = snapshot["top_stories"][0]
        return (f'I’d start with this report: “{lead["title"]}”. It was flagged because it’s linked to '
                f'{lead["entity"]}. That’s a possible impact, not confirmation they’ve been affected.')
    if not has_entities:
        intro = "This dashboard checks news and other reports against your suppliers, sites and routes. "
        if not snapshot["sources"]:
            return intro + "I don’t have any of yours to check yet. Connect a sheet with your suppliers or sites to get started."
        if any(s["status"] == "paused" for s in snapshot["sources"]):
            return intro + "I don’t see any suppliers or sites yet, and a connected source is paused. Check that source first."
        return intro + "You’ve added a source, but I don’t see any suppliers or sites from it yet. Check its import status."
    if not snapshot["follows"]:
        return "You have places or businesses to watch, but you’re not following any risk categories. Choose a category to see matching reports."
    return ("I see no open reports matching what you track in the categories you follow. "
            "That’s what’s on the dashboard, not a guarantee that nothing’s happening. You can ask which sources have reported recently.")
