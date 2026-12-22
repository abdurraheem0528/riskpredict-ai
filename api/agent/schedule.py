"""When a scheduled report runs next, and its schedule in words (docs/agent.md).

A schedule is a wall-clock time in the person's own time zone, so "every Monday at 9:00" stays at 9:00 when the
clocks change. On the day they change, a time that does not exist moves to the next minute that does, and a time
that happens twice is the first of the two. Standard library only: the worker uses this too.
"""

from __future__ import annotations

import datetime as dt
import re
from calendar import monthrange
from dataclasses import dataclass
from zoneinfo import ZoneInfo

CADENCES = ("once", "daily", "weekdays", "weekly", "monthly")
DAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December")  # fmt: skip


class ScheduleError(ValueError):
    """What is wrong with a schedule, in plain words, and which part of it."""

    def __init__(self, field: str, message: str) -> None:
        super().__init__(message)
        self.field = field


def zone(name: str) -> ZoneInfo:
    try:
        if not isinstance(name, str) or len(name) > 64:
            raise ValueError
        return ZoneInfo(name)
    except (KeyError, ValueError, OSError):  # unknown, malformed, or the name of a folder ("Asia")
        raise ScheduleError("timezone", "That time zone is not known. Use a name like Asia/Karachi.") from None


def _whole(value, low: int, high: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


@dataclass(frozen=True)
class Schedule:
    """``time`` and ``date`` may be given as text ("09:00", "2026-12-24"). Raises :class:`ScheduleError`."""

    cadence: str
    time: dt.time
    timezone: str
    weekday: int | None = None  # weekly: 0 is Monday
    month_day: int | None = None  # monthly: a shorter month uses its last day
    date: dt.date | None = None  # once

    def __post_init__(self) -> None:
        if self.cadence not in CADENCES:
            raise ScheduleError("cadence", "Choose how often: once, daily, weekdays, weekly or monthly.")
        at, day = self.time, self.date
        if isinstance(at, str) and (m := re.fullmatch(r"([01]\d|2[0-3]):([0-5]\d)", at, re.ASCII)):
            at = dt.time(int(m[1]), int(m[2]))
        if not isinstance(at, dt.time):
            raise ScheduleError("time", "Give the time as hours and minutes, like 09:00.")
        at = dt.time(at.hour, at.minute)
        try:
            day = dt.date.fromisoformat(day) if isinstance(day, str) else day
        except ValueError:
            raise ScheduleError("date", "Give the date as year, month and day, like 2026-12-24.") from None
        zone(self.timezone)
        if self.cadence == "weekly" and not _whole(self.weekday, 0, 6):
            raise ScheduleError("weekday", "Choose a day of the week.")
        if self.cadence == "monthly" and not _whole(self.month_day, 1, 31):
            raise ScheduleError("month_day", "Choose a day of the month, from 1 to 31.")
        if self.cadence == "once" and not isinstance(day, dt.date):
            raise ScheduleError("date", "Choose a date.")
        # Only what this cadence uses is kept, so two equal schedules compare as equal.
        for name, value in (("time", at), ("weekday", self.weekday if self.cadence == "weekly" else None),
                            ("month_day", self.month_day if self.cadence == "monthly" else None),
                            ("date", day if self.cadence == "once" else None)):  # fmt: skip
            object.__setattr__(self, name, value)


def _instant(day: dt.date, at: dt.time, tz: ZoneInfo) -> dt.datetime:
    """That minute on that day, as UTC."""
    local = dt.datetime.combine(day, at)  # fold=0: the first of a minute that happens twice
    while True:
        utc = local.replace(tzinfo=tz).astimezone(dt.UTC)
        if utc.astimezone(tz).replace(tzinfo=None) == local:
            return utc
        local += dt.timedelta(minutes=1)  # the clocks skip this minute


def _runs_on(s: Schedule, day: dt.date) -> bool:
    if s.cadence == "weekdays":
        return day.weekday() < 5
    if s.cadence == "weekly":
        return day.weekday() == s.weekday
    if s.cadence == "monthly":
        return day.day == min(s.month_day, monthrange(day.year, day.month)[1])
    return True


def next_run(schedule: Schedule, after: dt.datetime) -> dt.datetime | None:
    """The first run later than ``after`` (an aware time), in UTC. None when a single run is over."""
    tz = zone(schedule.timezone)
    if schedule.cadence == "once":
        at = _instant(schedule.date, schedule.time, tz)
        return at if at > after else None
    today = after.astimezone(tz).date()
    for i in range(-1, 63):  # every cadence has a day within two months
        day = today + dt.timedelta(days=i)
        if _runs_on(schedule, day) and (at := _instant(day, schedule.time, tz)) > after:
            return at
    raise AssertionError("a repeating schedule always has a next run")


# --- in words --------------------------------------------------------------------------------


def clock(at: dt.time) -> str:
    """ "9:00 am", "12:30 pm"."""
    return f"{at.hour % 12 or 12}:{at.minute:02d} {'am' if at.hour < 12 else 'pm'}"


def ordinal(n: int) -> str:
    return f"{n}{'th' if 10 < n % 100 < 14 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def day_words(day: dt.date, today: dt.date) -> str:
    """ "24 December", with the year when it is not this one."""
    return f"{day.day} {MONTHS[day.month - 1]}" + (f" {day.year}" if day.year != today.year else "")


def moment(at: dt.datetime, timezone: str, now: dt.datetime | None = None) -> str:
    """ "Monday 28 December at 9:00 am", as the clock on the person's wall shows it."""
    tz = zone(timezone)
    local = at.astimezone(tz)
    today = (now or dt.datetime.now(dt.UTC)).astimezone(tz).date()
    return f"{DAYS[local.weekday()]} {day_words(local.date(), today)} at {clock(local.time())}"


def describe(schedule: Schedule, today: dt.date | None = None) -> str:
    """ "Every Monday at 9:00 am", "On 24 December at 5:00 pm"."""
    if schedule.cadence == "once":
        today = today or dt.datetime.now(zone(schedule.timezone)).date()
        when = f"On {day_words(schedule.date, today)}"
    elif schedule.cadence == "monthly":
        # Every month has a last day, so the 31st is exactly that.
        when = "Monthly on the " + ("last day" if schedule.month_day == 31 else ordinal(schedule.month_day))
    else:
        when = {"daily": "Every day", "weekdays": "Every weekday"}.get(schedule.cadence) or f"Every {DAYS[schedule.weekday]}"
    return f"{when} at {clock(schedule.time)}"
