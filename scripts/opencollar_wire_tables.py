#!/usr/bin/env python3
"""Build the OpenCollar driver's wire tables (`wire-tables.json`) from the firmware schemas the
Smart Parks settings app bundles (decision D446).

    uv run scripts/opencollar_wire_tables.py <path to a ble-settings-app checkout>

One table per bundled firmware release: where every setting, command and value lives on the wire
in that release, with its length, type and range. The catalogues beside it (`catalog.json`,
`catalog-v8.json`) describe one release per generation and are right for reading; a write needs
the table of the device's own release, because an id has meant different settings over time
(0x38 is `ublox_min_satellites_timer` in 7.x and `rf_scan_enabled` up to 6.15). A release whose
table equals the one before it is stored as `same_as`.

The app bundles no schema for 7.3.0, the last release before the family format. Its table comes
from `catalog.json`, which was generated from that release's own settings table.
"""

import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DRIVER = ROOT / "shared" / "shared" / "device_drivers" / "opencollar"
OUT = DRIVER / "wire-tables.json"
#: The release the app has no schema for, and the catalogue that holds its table.
FROM_CATALOG = {(7, 3, 0): DRIVER / "catalog.json"}


def number(text: Any) -> int:
    return int(str(text), 16)


def bound(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def table(schema: dict[str, Any]) -> dict[str, Any]:
    settings = {
        name: [
            number(item["family"]) if "family" in item else None,
            number(item["id"]),
            int(item["length"]),
            str(item["conversion"]),
            bound(item.get("min")),
            bound(item.get("max")),
        ]
        for name, item in schema["settings"].items()
    }
    commands = {
        name: [number(item["id"]), int(item["length"])] for name, item in schema["commands"].items()
    }
    values = {
        name: [number(item["family"]) if "family" in item else None, number(item["id"])]
        for name, item in schema["values"].items()
    }
    return {"settings": settings, "commands": commands, "values": values}


def catalog_table(catalog: dict[str, Any]) -> dict[str, Any]:
    """The same table from one of the driver's catalogues (plain ids, no families)."""
    settings = {
        item["name"]: [
            None,
            int(item["id"]),
            int(item["length"]),
            str(item["type"]),
            bound(item.get("min")),
            bound(item.get("max")),
        ]
        for item in catalog["settings"]
    }
    commands = {
        item["name"]: [int(item["id"]), int(item["argument_length"])]
        for item in catalog["commands"]
    }
    values = {item["name"]: [None, int(item["id"])] for item in catalog["values"]}
    return {"settings": settings, "commands": commands, "values": values}


def main() -> None:
    app = Path(sys.argv[1]).resolve()
    commit = subprocess.run(
        ["git", "-C", str(app), "rev-parse", "--short", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    found: dict[tuple[int, ...], dict[str, Any]] = {}
    for path in (app / "settings").glob("*.json"):
        match = re.search(r"v(\d+)\.(\d+)\.(\d+)", path.name)
        if match is None:
            raise SystemExit(f"no version in {path.name}")
        found[tuple(int(part) for part in match.groups())] = table(json.loads(path.read_text()))
    for version, path in FROM_CATALOG.items():
        if version in found:
            raise SystemExit(f"the app bundles {version} now; drop it from FROM_CATALOG")
        found[version] = catalog_table(json.loads(path.read_text()))
    tables: dict[str, Any] = {}
    previous: tuple[str, dict[str, Any]] | None = None
    for version in sorted(found):
        name = ".".join(str(part) for part in version)
        if previous is not None and previous[1] == found[version]:
            tables[name] = {"same_as": previous[0]}
            continue
        tables[name] = found[version]
        previous = (name, found[version])
    document = {
        "source": "settings/settings-v<version>.json of SmartParksOrg/ble-settings-app, the "
        "firmware's own settings table per release",
        "app_commit": commit,
        "from_catalog": [".".join(str(part) for part in version) for version in FROM_CATALOG],
        "setting": "[family or null, id, length, type, lowest, highest]",
        "command": "[id, argument length]",
        "value": "[family or null, id]",
        "tables": tables,
    }
    OUT.write_text(json.dumps(document, separators=(",", ":")) + "\n")
    print(f"{len(tables)} releases, {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    main()
