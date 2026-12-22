"""When a scheduled report runs next (api/agent/schedule.py): time zones, clock changes, month ends, words.

No database. The clock changes are real ones: London 29 March and 25 October 2026, New York 8 March and
1 November 2026, Lord Howe Island (half an hour) 5 April and 4 October 2026. Karachi never changes.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.agent.schedule import Schedule, ScheduleError, clock, describe, moment, next_run, ordinal



def at(text: str, tz: str = "UTC") -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=ZoneInfo(tz))


def local(when: datetime | None, tz: str) -> str:
    return when.astimezone(ZoneInfo(tz)).strftime("%a %Y-%m-%d %H:%M %z")


def runs(schedule: Schedule, after: datetime, n: int) -> list[str]:
    out = []
    for _ in range(n):
        after = next_run(schedule, after)
        out.append(local(after, schedule.timezone))
    return out


def test_every_monday_at_nine_in_karachi():
    s = Schedule("weekly", time(9), "Asia/Karachi", weekday=0)
    # Tuesday 22 December 2026: the next Monday is the 28th, at 04:00 UTC.
    assert next_run(s, at("2026-12-22 09:55")) == datetime(2026, 12, 28, 4, tzinfo=UTC)
    # On the Monday itself: before nine it is today, at nine or later it is next week.
    assert local(next_run(s, at("2026-12-28 08:59", "Asia/Karachi")), "Asia/Karachi") == "Mon 2026-12-28 09:00 +0500"
    assert local(next_run(s, at("2026-12-28 09:00", "Asia/Karachi")), "Asia/Karachi") == "Mon 2027-01-04 09:00 +0500"
    # It is already Monday in Karachi while it is still Sunday in UTC.
    early = Schedule("weekly", time(2), "Asia/Karachi", weekday=0)
    assert next_run(early, at("2026-12-27 20:00")) == datetime(2026, 12, 27, 21, tzinfo=UTC)


def test_nine_stays_nine_when_the_clocks_change():
    london = Schedule("daily", time(9), "Europe/London")
    assert runs(london, at("2026-03-28 00:00"), 3) == [
        "Sat 2026-03-28 09:00 +0000", "Sun 2026-03-29 09:00 +0100", "Mon 2026-03-30 09:00 +0100"]  # fmt: skip
    new_york = Schedule("weekly", time(9), "America/New_York", weekday=6)
    assert runs(new_york, at("2026-10-26 00:00"), 2) == ["Sun 2026-11-01 09:00 -0500", "Sun 2026-11-08 09:00 -0500"]


@pytest.mark.parametrize("tz, day, asked, happens", [
    ("Europe/London", "2026-03-29", time(1, 30), "Sun 2026-03-29 02:00 +0100"),
    ("America/New_York", "2026-03-08", time(2, 30), "Sun 2026-03-08 03:00 -0400"),
    ("Australia/Lord_Howe", "2026-10-04", time(2, 15), "Sun 2026-10-04 02:30 +1100"),
])  # fmt: skip
def test_a_time_the_clocks_skip_moves_to_the_next_real_minute(tz, day, asked, happens):
    midnight = at(f"{day} 00:00", tz)
    s = Schedule("daily", asked, tz)
    first = next_run(s, midnight)
    assert local(first, tz) == happens
    # Once that day, and at the usual time the day after.
    after = next_run(s, first).astimezone(ZoneInfo(tz))
    assert after.date() == midnight.date() + timedelta(days=1) and after.time() == asked
    # The minutes on either side of the gap are untouched.
    edge = midnight.replace(hour=int(happens[15:17]), minute=int(happens[18:20]))
    assert next_run(Schedule("daily", edge.time(), tz), midnight) == first


@pytest.mark.parametrize("tz, day, asked, happens", [
    ("Europe/London", "2026-10-25", time(1, 30), "Sun 2026-10-25 01:30 +0100"),
    ("America/New_York", "2026-11-01", time(1, 30), "Sun 2026-11-01 01:30 -0400"),
    ("Australia/Lord_Howe", "2026-04-05", time(1, 45), "Sun 2026-04-05 01:45 +1100"),
])  # fmt: skip
def test_a_time_that_happens_twice_runs_once_the_first_time(tz, day, asked, happens):
    s = Schedule("daily", asked, tz)
    first = next_run(s, at(f"{day} 00:00", tz))
    assert local(first, tz) == happens
    # From the first until well past the second, the next run is tomorrow's.
    for minutes in (0, 1, 30, 60, 90):
        after = next_run(s, first + timedelta(minutes=minutes)).astimezone(ZoneInfo(tz))
        assert after.date() == first.astimezone(ZoneInfo(tz)).date() + timedelta(days=1) and after.time() == asked


def test_a_skipped_time_late_at_night_runs_after_midnight_and_only_once():
    # Nuuk goes from 23:00 straight to midnight on Saturday 27 March 2027.
    s = Schedule("daily", time(23, 30), "America/Nuuk")
    got = [datetime.strptime(r, "%a %Y-%m-%d %H:%M %z") for r in runs(s, at("2027-03-27 12:00", "America/Nuuk"), 3)]
    assert [f"{g:%d %H:%M}" for g in got] == ["28 00:00", "28 23:30", "29 23:30"]


def test_weekdays_skip_the_weekend():
    s = Schedule("weekdays", time(8, 30), "Asia/Karachi")
    assert [r[:14] for r in runs(s, at("2026-12-24 12:00", "Asia/Karachi"), 3)] == [
        "Fri 2026-12-25", "Mon 2026-12-28", "Tue 2026-12-29"]  # fmt: skip


def test_the_31st_is_the_last_day_of_a_shorter_month():
    s = Schedule("monthly", time(9), "Europe/London", month_day=31)
    assert [r[4:14] for r in runs(s, at("2027-01-01 00:00"), 5)] == [
        "2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]  # fmt: skip
    leap = Schedule("monthly", time(9), "Europe/London", month_day=30)
    assert [r[4:14] for r in runs(leap, at("2028-01-31 00:00"), 2)] == ["2028-02-29", "2028-03-30"]
    first = Schedule("monthly", time(9), "Europe/London", month_day=1)
    assert [r[4:14] for r in runs(first, at("2026-12-01 09:00"), 2)] == ["2027-01-01", "2027-02-01"]


def test_once_is_over_when_it_has_passed():
    s = Schedule("once", time(17), "Asia/Karachi", date=date(2026, 12, 24))
    when = datetime(2026, 12, 24, 12, tzinfo=UTC)
    assert next_run(s, when - timedelta(seconds=1)) == when
    assert next_run(s, when) is None and next_run(s, when + timedelta(days=400)) is None


def test_every_run_is_later_than_the_one_before_in_every_zone_all_year():
    """A year of daily 02:15 runs: one a day, never repeated, never going back."""
    for tz in ("Asia/Karachi", "Europe/London", "America/New_York", "Australia/Lord_Howe", "Africa/Cairo",
               "America/Santiago", "Asia/Beirut", "Pacific/Chatham", "America/Havana"):  # fmt: skip
        s, now, days = Schedule("daily", time(2, 15), tz), at("2026-01-01 00:00"), []
        while now < at("2027-01-01 00:00"):
            later = next_run(s, now)
            assert later > now
            now = later
            days.append(now.astimezone(ZoneInfo(tz)).date())
        assert len(days) == len(set(days)) and (days[-1] - days[0]).days == len(days) - 1, tz


def test_words():
    today = date(2026, 12, 22)
    z = "Asia/Karachi"
    assert describe(Schedule("weekly", time(9), z, weekday=0)) == "Every Monday at 9:00 am"
    assert describe(Schedule("weekdays", time(8, 30), z)) == "Every weekday at 8:30 am"
    assert describe(Schedule("daily", time(0, 5), z)) == "Every day at 12:05 am"
    assert describe(Schedule("once", time(17), z, date=date(2026, 12, 24)), today) == "On 24 December at 5:00 pm"
    assert describe(Schedule("once", time(12), z, date=date(2027, 1, 4)), today) == "On 4 January 2027 at 12:00 pm"
    assert describe(Schedule("monthly", time(9), z, month_day=1)) == "Monthly on the 1st at 9:00 am"
    assert describe(Schedule("monthly", time(9), z, month_day=22)) == "Monthly on the 22nd at 9:00 am"
    assert describe(Schedule("monthly", time(9), z, month_day=31)) == "Monthly on the last day at 9:00 am"
    assert [ordinal(n) for n in (1, 2, 3, 4, 11, 12, 13, 21, 23, 30)] == [
        "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "23rd", "30th"]  # fmt: skip
    assert clock(time(12, 30)) == "12:30 pm" and clock(time(23, 59)) == "11:59 pm"
    assert moment(at("2026-12-28 04:00"), z, at("2026-12-22 00:00")) == "Monday 28 December at 9:00 am"


def test_text_is_accepted_and_what_a_cadence_does_not_use_is_dropped():
    s = Schedule("weekly", "09:00", "Asia/Karachi", weekday=0, month_day=5, date="2026-12-24")
    assert s == Schedule("weekly", time(9), "Asia/Karachi", weekday=0)
    assert Schedule("once", "17:00", "UTC", date="2026-12-24").date == date(2026, 12, 24)


@pytest.mark.parametrize("field, values", [
    ("cadence", {"cadence": "hourly"}),
    ("time", {"time": "9am"}), ("time", {"time": None}), ("time", {"time": "25:00"}), ("time", {"time": "9:00"}),
    ("time", {"time": "09:00:30"}),
    ("timezone", {"timezone": "Mars/Olympus"}), ("timezone", {"timezone": "Asia"}), ("timezone", {"timezone": ""}),
    ("timezone", {"timezone": "../etc/passwd"}), ("timezone", {"timezone": None}), ("timezone", {"timezone": "x" * 65}),
    ("weekday", {"weekday": None}), ("weekday", {"weekday": 7}), ("weekday", {"weekday": True}),
    ("month_day", {"cadence": "monthly"}), ("month_day", {"cadence": "monthly", "month_day": 0}),
    ("date", {"cadence": "once"}), ("date", {"cadence": "once", "date": "24/12/2026"}),
])  # fmt: skip
def test_what_is_wrong_is_named_in_plain_words(field, values):
    good = {"cadence": "weekly", "time": "09:00", "timezone": "Asia/Karachi", "weekday": 0}
    with pytest.raises(ScheduleError) as e:
        Schedule(**{**good, **values})
    assert e.value.field == field and str(e.value).endswith(".") and str(e.value)[0].isupper()
