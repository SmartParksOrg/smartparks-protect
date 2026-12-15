"""The frame behind the public decoder's fields (decision D484): written again, it is the
frame the device sent."""

import uuid
from datetime import UTC, datetime

from shared.device_drivers.base import SourceEventData
from shared.device_drivers.opencollar import OpenCollarDriver
from shared.device_drivers.opencollar.decoded import frame_from_decoded

# Frames of the Studio Alpino workspace as dev-protect received them on 2026-12-15.
STATUS_FRAMES = (
    "f40e0400710083e47d88761872550000",
    "f40e00007100881a8089781872550000",
    "f40e040072008ce47d8d7d1872550000",
)
POSITION_FRAME = "930efa47216b0d7a821b4efe46051400"
#: What akenza's database kept of `POSITION_FRAME`.
POSITION_FIELDS = {
    "fix_timestamp": 1797343226,
    "latitude": 46.1535757,
    "h_acc_est": 20,
    "longitude": 8.8538702,
}


def public_status(frame: bytes) -> dict[str, float]:
    """The status message as `codec.js` decodes it, with `rf_scan` as akenza's type adds it."""
    b = frame

    def mapped(byte: int) -> float:
        return byte * 200 / 255 - 100

    return {
        "reset": b[2],
        "bat": b[4] * 10 + 2500,
        "chg": b[14] * 100 + 5000 if b[14] else 0,
        "temp": mapped(b[6]),
        "uptime": b[7],
        "locked": b[5] >> 1 & 1,
        "msg": b[5] & 1,
        "acc_x": mapped(b[8]),
        "acc_y": mapped(b[9]),
        "acc_z": mapped(b[10]),
        "lr_sat": b[5] >> 4,
        "err_lr": b[3] & 1,
        "err_lr_join": b[5] >> 2 & 1,
        "err_ble": b[3] >> 1 & 1,
        "err_ublox": b[3] >> 2 & 1,
        "err_acc": b[3] >> 3 & 1,
        "err_bat": b[3] >> 4 & 1,
        "err_ublox_fix": b[3] >> 5 & 1,
        "err_flash": b[3] >> 6 & 1,
        "ver_fw_major": b[12] >> 4,
        "ver_fw_minor": b[12] & 15,
        "ver_hw_major": b[11] >> 4,
        "ver_hw_minor": b[11] & 15,
        "ver_hw_type": b[13] & 15,
        "ver_fw_type": b[13] >> 4,
        "sat_support": b[15] & 1,
        "rf_scan": b[15] >> 1 & 1,
        "sat_try": b[15] >> 4,
        "fence": b[15] >> 2 & 1,
    }


def test_position_frame_is_the_one_the_device_sent():
    assert frame_from_decoded(POSITION_FIELDS) == (13, bytes.fromhex(POSITION_FRAME))


def test_status_frames_are_the_ones_the_devices_sent():
    for frame_hex in (*STATUS_FRAMES, "f40e057fff37ff0500ff80186215c8f7"):
        frame = bytes.fromhex(frame_hex)
        assert frame_from_decoded(public_status(frame)) == (4, frame), frame_hex


def test_status_without_rf_scan_reads_the_bit_as_off():
    fields = public_status(bytes.fromhex(STATUS_FRAMES[0]))
    del fields["rf_scan"]
    assert frame_from_decoded(fields) == (4, bytes.fromhex(STATUS_FRAMES[0]))


def test_nothing_is_guessed():
    status = public_status(bytes.fromhex(STATUS_FRAMES[0]))
    assert frame_from_decoded({}) is None
    assert frame_from_decoded({"type": "JOIN_ACCEPT"}) is None
    assert frame_from_decoded({**POSITION_FIELDS, "altitude": 300}) is None  # another message
    assert frame_from_decoded({**POSITION_FIELDS, "latitude": "46.1"}) is None
    assert frame_from_decoded({**POSITION_FIELDS, "h_acc_est": 70000}) is None
    assert frame_from_decoded({**status, "bat": 9000}) is None
    assert frame_from_decoded({**status, "lr_sat": 16}) is None
    assert frame_from_decoded({k: v for k, v in status.items() if k != "temp"}) is None


def test_a_rebuilt_frame_decodes_like_a_live_uplink():
    port, frame = OpenCollarDriver.frame_from_decoded(POSITION_FIELDS) or (0, b"")
    at = datetime(2026, 12, 15, 14, 0, 31, 43000, tzinfo=UTC)
    records = OpenCollarDriver().decode(
        SourceEventData(
            id=1,
            event_type="uplink",
            payload={},
            provider_metadata={},
            network_received_at=at,
            ingested_at=at,
            device_attributes={"id": str(uuid.uuid4())},
            device_type_settings={},
            frame=frame,
            f_port=port,
        )
    )
    position = records.positions[0]
    assert position.time == datetime(2026, 12, 15, 14, 0, 26, tzinfo=UTC)
    assert (position.latitude, position.longitude) == (46.1535757, 8.8538702)
    assert position.accuracy_m == 20.0
