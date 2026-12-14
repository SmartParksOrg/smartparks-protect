"""The serial of OpenCollar devices that never got it from their DevEUI (decision D482, Tim,
2026-12-14: SP051552 showed no serial after a move and the DevEUI looked lost).

Decision D101 fills an empty serial from the first LoRaWAN identity at the moment the identity
is linked. Devices linked before that was built (2026-09-06), devices from the CSV import and
identities linked under a data source never passed there. This fills them the same way: the
DevEUI of the identity seen first, upper case. A DevEUI that is another device's serial already
is left alone, as D101 leaves it, since serials are unique; when two devices without a serial
share a DevEUI the older device gets it.

Revision ID: 0075
Revises: 0074
"""

from __future__ import annotations

from alembic import op

revision: str = "0075"
down_revision: str | None = "0074"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        WITH first_identity AS (
            SELECT DISTINCT ON (d.id) d.id AS device_id, d.created_at,
                   upper(i.external_id) AS serial
            FROM devices d
            JOIN device_types t ON t.id = d.device_type_id AND t.driver_key = 'opencollar'
            JOIN external_identities i ON i.device_id = d.id AND i.identity_type = 'dev_eui'
            WHERE d.serial_number IS NULL OR d.serial_number = ''
            ORDER BY d.id, i.first_seen_at NULLS LAST, i.created_at, i.id
        ),
        one_per_serial AS (
            SELECT DISTINCT ON (serial) device_id, serial
            FROM first_identity
            ORDER BY serial, created_at, device_id
        )
        UPDATE devices d
        SET serial_number = o.serial
        FROM one_per_serial o
        WHERE d.id = o.device_id
          AND NOT EXISTS (
              SELECT 1 FROM devices other
              WHERE upper(other.serial_number) = o.serial AND other.id <> d.id
          )
        """
    )


def downgrade() -> None:
    pass  # the filled serials are true; nothing to undo
