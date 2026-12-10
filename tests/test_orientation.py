import unittest

from api.assistant.orientation import is_overview, overview


class OverviewTests(unittest.TestCase):
    def test_broad_question_not_a_specific_followup(self):
        self.assertTrue(is_overview("Hi, I’m new here. What’s going on?"))
        self.assertTrue(is_overview("whats happening"))
        self.assertFalse(is_overview("What's going on with my supplier?"))
        self.assertFalse(is_overview("What's going on? Why was the port flagged?"))

    def test_new_existing_paused_and_reported(self):
        snap = {"sources": [], "top_stories": [], "follows": "everything"}
        self.assertIn("connect a sheet", overview(snap, False).lower())
        self.assertIn("no open", overview(snap, True).lower())
        snap["sources"] = [{"status": "paused"}]
        self.assertIn("paused", overview(snap, False).lower())
        snap["top_stories"] = [{"title": "Road closed near Northport", "entity": "Pine Works"}]
        self.assertIn("Road closed near Northport", overview(snap, True))
        self.assertIn("Pine Works", overview(snap, True))
