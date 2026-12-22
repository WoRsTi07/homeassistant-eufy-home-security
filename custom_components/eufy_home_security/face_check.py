"""Late face identification of a HomeBase detection (fork patch for Mum's setup).

A HomeBase 3 pushes a person detection the moment it sees a body. Whether the face
belongs to someone in its face library is often only decided afterwards, while the
recording runs: the eufy app then shows the name in its event list, but no second
push follows. So a ``person`` / ``stranger`` detection that names nobody is looked up
again a little later:

- After :data:`CHECK_DELAYS` seconds the station's newest history page is asked
  (CMD_DATABASE 1306, verb 10011, the same query the eufy app's event list sends).
  Besides ``history_record_info`` every page carries the station's AI tables (the
  crops of the page's records, with a ``person_id``) and its whole person library
  (``person_basic_info``).
- The detection's ``record_id`` picks its AI rows; their ``person_id`` picks the
  person rows. A person row with a name is someone the user named in the eufy app:
  the detection is re-dispatched as an identified person (event 3111, with that name)
  to the camera's entities, as a later push of the same occurrence would be.
- Every check ends with the bus event :data:`EVENT_FACE_CHECK`
  (``entity_id`` of the camera's detection event entity, ``known``, ``person_name``),
  so an automation can hold its notification until the check is done.

The query uses the library's session internals (pinned library version): a failure is
logged and counts as "not identified".
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
import time
from collections.abc import Callable, Iterable, Mapping
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er

from eufy_home_security import DetectionType, SecurityEvent, entity_unique_id
from eufy_home_security.p2p._json import json_int
from eufy_home_security.p2p.messages import (
    CMD_DATABASE,
    DB_QUERY_HISTORY,
    decode_database_rows,
    history_query_payload,
    record_id_day,
)
from eufy_home_security.p2p.xzyh import FrameType

from .const import DETECTION_EVENT_KEY, DOMAIN

if TYPE_CHECKING:
    from eufy_home_security import Station

    from . import EufyConfigEntry

_LOGGER = logging.getLogger(__name__)

EVENT_FACE_CHECK: Final = f"{DOMAIN}_face_check"
# Seconds after the detection at which the station is asked; the last one decides.
CHECK_DELAYS: Final = (12, 25, 40)
QUERY_TIMEOUT_SECONDS: Final = 10.0
PAGE_SIZE: Final = 30
# A HomeBase 3 detection that names a person but not who: the ones worth a second look.
_UNNAMED: Final = frozenset({DetectionType.PERSON, DetectionType.STRANGER_PERSON})
_IDENTIFIED_EVENT_TYPE: Final = 3111
_HISTORY_TABLE: Final = "history_record_info"
_PERSON_TABLE: Final = "person_basic_info"
_LIBRARY_TABLES: Final = frozenset(
    {_HISTORY_TABLE, _PERSON_TABLE, "face_feature_info", "reid_feature_info"}
)
_NAME_KEYS: Final = ("face_name", "person_name", "nick_name", "name", "reid_name")
_HISTORY_DATE_FORMAT: Final = "%Y%m%d"


def _tables(obj: Mapping[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """The reply's rows per table name (rows of a wrapper naming no table under '')."""
    tables: dict[str, list[dict[str, Any]]] = {}
    for entry in decode_database_rows(obj) or []:
        name = str(entry.get("table_name") or "")
        inner = entry.get("payload")
        rows = tables.setdefault(name, [])
        if isinstance(inner, list):
            rows.extend(row for row in inner if isinstance(row, dict))
        elif isinstance(inner, str):
            continue
        else:
            rows.append(dict(entry))
    return tables


def _row_int(row: Mapping[str, Any], key: str) -> int | None:
    return json_int(row.get(key))


def record_person_ids(
    tables: Mapping[str, Iterable[Mapping[str, Any]]], record_id: int
) -> tuple[set[int], bool]:
    """The ``person_id`` values the AI tables hold for ``record_id``, and whether any AI
    row of that record was there at all (the station has analysed it)."""
    ids: set[int] = set()
    seen = False
    for name, rows in tables.items():
        if name in _LIBRARY_TABLES:
            continue
        for row in rows:
            if _row_int(row, "record_id") != record_id:
                continue
            seen = True
            person = _row_int(row, "person_id")
            if person is not None and person > 0:
                ids.add(person)
    return ids, seen


def person_names(tables: Mapping[str, Iterable[Mapping[str, Any]]]) -> dict[int, str]:
    """``person_id`` → the name the user gave that person (unnamed people left out)."""
    names: dict[int, str] = {}
    for row in tables.get(_PERSON_TABLE, ()):
        person = _row_int(row, "person_id")
        if person is None:
            continue
        for key in _NAME_KEYS:
            value = row.get(key)
            if isinstance(value, str) and value.strip():
                names[person] = value.strip()[:64]
                break
    return names


async def async_history_page_raw(station: Station, record_id: int) -> Mapping[str, Any]:
    """The station's newest history page of ``record_id``'s day, as the raw reply."""
    day = record_id_day(record_id)
    if day is None:
        raise ValueError("record_id carries no day")
    session: Any = station.session
    await session.async_connect()
    creds = session._require_creds()
    sent: set[str] = set()

    def send() -> None:
        transaction = str(int(time.time() * 1000))
        sent.add(transaction)
        payload = history_query_payload(
            day.strftime(_HISTORY_DATE_FORMAT),
            (day + timedelta(days=1)).strftime(_HISTORY_DATE_FORMAT),
            count=PAGE_SIZE,
            start_id=0,
            transaction=transaction,
        )
        session._send_secure(session._station_msg(creds.account_id, CMD_DATABASE, payload))

    def match(inbound: Any) -> Mapping[str, Any] | None:
        if inbound.type != FrameType.DB_SYNC or (obj := inbound.json()) is None:
            return None
        if json_int(obj.get("cmd")) != DB_QUERY_HISTORY:
            return None
        echoed = obj.get("transaction")
        if echoed is None or str(echoed) not in sent:
            return None
        return obj

    lock: asyncio.Lock = session._history._lock
    async with lock:
        result = await session._request(
            send,
            match,
            timeout=QUERY_TIMEOUT_SECONDS,
            label="face check history query",
            send_only_under_lock=True,
        )
    return result  # type: ignore[no-any-return]


class FaceChecker:
    """Schedules the late identification of unnamed person detections."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry: EufyConfigEntry,
        redispatch: Callable[[SecurityEvent], None],
    ) -> None:
        self._hass = hass
        self._entry = entry
        self._redispatch = redispatch
        self._pending: set[tuple[str, int]] = set()

    @callback
    def async_detection(self, station: Station, event: SecurityEvent) -> None:
        """Check ``event`` later when it is an unnamed person on a HomeBase camera."""
        if (
            station.is_standalone
            or event.detection not in _UNNAMED
            or event.person_name
            or event.record_id is None
            or event.device_sn is None
            or event.enriches
        ):
            return
        key = (station.serial, event.record_id)
        if key in self._pending:
            return
        self._pending.add(key)
        self._entry.async_create_background_task(
            self._hass,
            self._async_check(station, event, key),
            f"{DOMAIN} face check",
        )

    def _event_entity_id(self, device_sn: str) -> str | None:
        registry = er.async_get(self._hass)
        return registry.async_get_entity_id(
            "event", DOMAIN, entity_unique_id(device_sn, DETECTION_EVENT_KEY)
        )

    async def _async_check(
        self, station: Station, event: SecurityEvent, key: tuple[str, int]
    ) -> None:
        record_id = key[1]
        name: str | None = None
        started = time.monotonic()
        try:
            for delay in CHECK_DELAYS:
                wait = delay - (time.monotonic() - started)
                if wait > 0:
                    await asyncio.sleep(wait)
                try:
                    obj = await async_history_page_raw(station, record_id)
                except Exception as err:  # noqa: BLE001 - any failure: not identified
                    _LOGGER.info("Face check of record %s: query failed (%s)", record_id, err)
                    continue
                tables = _tables(obj)
                ids, analysed = record_person_ids(tables, record_id)
                names = person_names(tables)
                _LOGGER.info(
                    "Face check of record %s after %.0f s: tables %s, analysed %s,"
                    " person ids %s, named people %s",
                    record_id,
                    time.monotonic() - started,
                    sorted(f"{n}:{len(r)}" for n, r in tables.items()),
                    analysed,
                    sorted(ids),
                    sorted(names),
                )
                found = sorted(names[p] for p in ids if p in names)
                if found:
                    name = found[0]
                    break
        finally:
            self._pending.discard(key)
        entity_id = self._event_entity_id(event.device_sn) if event.device_sn else None
        if name is not None:
            upgraded = dataclasses.replace(
                event, event_type=_IDENTIFIED_EVENT_TYPE, person_name=name
            )
            if upgraded.detection is DetectionType.IDENTITY_PERSON:
                _LOGGER.info("Face check of record %s: a known person", record_id)
                self._redispatch(upgraded)
            else:
                _LOGGER.info("Face check of record %s: upgrade not read as identified", record_id)
                name = None
        self._hass.bus.async_fire(
            EVENT_FACE_CHECK,
            {
                "entity_id": entity_id,
                "record_id": record_id,
                "known": name is not None,
                "person_name": name,
            },
        )
