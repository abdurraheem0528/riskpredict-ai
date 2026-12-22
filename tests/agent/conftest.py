"""The Agent's tests use the API tests' fixtures: the real app on a throwaway Postgres."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apiservice"))
