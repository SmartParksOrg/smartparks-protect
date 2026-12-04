"""Test connection and Sync devices on a data source: the platform's API called with the
stored credentials, its device list turned into identities to link."""

import uuid

import pytest

from shared.connectivity.adapters import chirpstack
from tests.api.conftest import actor
from tests.conftest import unique_name

pytestmark = pytest.mark.asyncio


async def test_connection_and_device_sync(client, db, monkeypatch):
    admin = await actor(client, db, superuser=True)
    source = (
        await client.post(
            "/api/v1/data-sources",
            json={
                "name": unique_name("cs"),
                "adapter_key": "chirpstack",
                "config": {"api_url": "grpcs://cs.example:443", "tenant_id": "t1"},
                "credentials": {"api_token": "k"},
            },
            headers=admin.headers,
        )
    ).json()
    base = f"/api/v1/data-sources/{source['id']}"

    async def ok(self):
        return {"ok": True, "tenant": "Smart Parks"}

    async def devices(self):
        return [
            {
                "external_id": "0016C001F01192A0",
                "identity_type": "dev_eui",
                "name": "SP051307",
                "attributes": {"application_id": "a1"},
            },
            {
                "external_id": "0016C001F01192A1",
                "identity_type": "dev_eui",
                "name": "SP051308",
                "attributes": {},
            },
        ]

    monkeypatch.setattr(chirpstack.ChirpStackManagement, "test_connection", ok)
    monkeypatch.setattr(chirpstack.ChirpStackManagement, "list_devices", devices)
    tested = (await client.post(f"{base}/test", headers=admin.headers)).json()
    assert tested["ok"] is True and tested["result"]["tenant"] == "Smart Parks"
    synced = (await client.post(f"{base}/sync-devices", headers=admin.headers)).json()
    assert synced == {"listed": 2, "created": 2, "updated": 0}
    again = (await client.post(f"{base}/sync-devices", headers=admin.headers)).json()
    assert again == {"listed": 2, "created": 0, "updated": 2}
    identities = (await client.get(f"{base}/identities", headers=admin.headers)).json()["items"]
    by_id = {i["external_id"]: i for i in identities}
    assert by_id["0016C001F01192A0"]["attributes"]["name"] == "SP051307"
    assert by_id["0016C001F01192A0"]["device_id"] is None  # to be linked from Needs attention

    async def refused(self):
        from shared.enums import ErrorCode
        from shared.trace import ApplicationError

        raise ApplicationError(
            code=ErrorCode.CONNECTIVITY_AUTH_FAILED,
            message="ChirpStack refused the API key",
            component="adapter.chirpstack",
        )

    monkeypatch.setattr(chirpstack.ChirpStackManagement, "test_connection", refused)
    failed = (await client.post(f"{base}/test", headers=admin.headers)).json()
    assert failed["ok"] is False and "refused" in failed["detail"]

    push_only = (
        await client.post(
            "/api/v1/data-sources",
            json={"name": unique_name("hook"), "adapter_key": "generic_http"},
            headers=admin.headers,
        )
    ).json()
    webhook = (
        await client.post(f"/api/v1/data-sources/{push_only['id']}/test", headers=admin.headers)
    ).json()
    assert webhook["ok"] is True and "webhook" in webhook["detail"]
    assert (
        await client.post(
            f"/api/v1/data-sources/{push_only['id']}/sync-devices", headers=admin.headers
        )
    ).status_code == 422


async def test_connect_applications_needs_the_token_copy_and_reports_per_application(
    client, db, monkeypatch
):
    """Decision D125: the action writes the webhook with its token to every application through
    the connector; a source without the encrypted copy is told to rotate the token first."""
    from sqlalchemy import select

    from shared.models import AuditLog, DataSource
    from shared.secrets import decrypt_json, encrypt_json

    admin = await actor(client, db, superuser=True)
    created = await client.post(
        "/api/v1/data-sources",
        json={
            "name": unique_name("ChirpStack"),
            "adapter_key": "chirpstack",
            "config": {"api_url": "grpc://cs:8080", "tenant_id": "t1"},
            "credentials": {"api_token": "key"},
        },
        headers=admin.headers,
    )
    assert created.status_code == 201, created.text
    source = created.json()
    token = source["webhook_token"]
    assert token and source["webhook_url"].endswith(f"?token={token}")
    base = f"/api/v1/data-sources/{source['id']}"
    seen: dict[str, str] = {}

    async def connect(self, url, *, dry_run=False, only=None):
        seen["url"] = url
        return [
            {"application_id": "a1", "name": "smartparks", "outcome": "connected", "urls": [url]},
            {"application_id": "a2", "name": "other", "outcome": "failed", "error": "refused"},
        ]

    async def status(self, base_url, url=None):
        seen["base"] = base_url
        return [{"application_id": "a1", "name": "smartparks", "state": "connected", "urls": []}]

    async def ok(self):
        return {"ok": True}

    monkeypatch.setattr(chirpstack.ChirpStackManagement, "connect_applications", connect)
    monkeypatch.setattr(chirpstack.ChirpStackManagement, "integration_status", status)
    monkeypatch.setattr(chirpstack.ChirpStackManagement, "test_connection", ok)
    result = await client.post(f"{base}/connect-applications", headers=admin.headers)
    assert result.status_code == 200, result.text
    body = result.json()
    assert (body["connected"], body["failed"], body["already"]) == (1, 1, 0)
    assert seen["url"].endswith(f"/api/v1/ingest/http/{source['id']}?token={token}")
    assert body["applications"][1]["error"] == "refused"
    audit = await db.scalar(
        select(AuditLog)
        .where(AuditLog.action == "data_source.applications_connected")
        .order_by(AuditLog.id.desc())
    )
    assert audit is not None and audit.details["connected"] == 1

    tested = (await client.post(f"{base}/test", headers=admin.headers)).json()
    assert tested["result"]["connected"] == 1 and seen["base"].endswith(source["id"])

    # a rotation keeps the copy in step with the hash
    rotated = (await client.post(f"{base}/webhook-token", headers=admin.headers)).json()
    row = await db.get(DataSource, uuid.UUID(source["id"]))
    await db.refresh(row)
    assert decrypt_json(row.credentials_encrypted)["webhook_token"] == rotated["webhook_token"]
    # saving new credentials tests the API again, so the Status view does not keep the
    # verdict on the old key
    from shared.trace import ApplicationError

    async def refused(self):
        raise ApplicationError(code="CONNECTIVITY_AUTH_FAILED", message="refused", component="x")

    def api_line(body):
        return next(c for c in body["channels"] if c["key"] == "api")

    monkeypatch.setattr(chirpstack.ChirpStackManagement, "test_connection", refused)
    assert (await client.post(f"{base}/test", headers=admin.headers)).json()["ok"] is False
    before = (await client.get(f"{base}/status", headers=admin.headers)).json()
    assert api_line(before)["state"] == "error" and "refused" in api_line(before)["detail"]
    monkeypatch.setattr(chirpstack.ChirpStackManagement, "test_connection", ok)
    saved = await client.patch(
        base, json={"credentials": {"api_token": "a-new-key"}}, headers=admin.headers
    )
    assert saved.status_code == 200, saved.text
    after = (await client.get(f"{base}/status", headers=admin.headers)).json()
    assert api_line(after)["state"] == "ok"

    # nothing on the platform posted with the old token: nothing is written
    assert (rotated["applications_updated"], rotated["applications_error"]) == (0, None)

    # an application that posts with the old token gets the new one at once, and no other
    async def stale(self, base_url, url=None):
        seen["status_url"] = url
        return [
            {"application_id": "a1", "name": "smartparks", "state": "stale", "urls": []},
            {"application_id": "a3", "name": "elsewhere", "state": "other", "urls": []},
        ]

    async def reconnect(self, url, *, dry_run=False, only=None):
        seen["url"], seen["only"] = url, only
        return [{"application_id": "a1", "name": "smartparks", "outcome": "updated", "urls": [url]}]

    monkeypatch.setattr(chirpstack.ChirpStackManagement, "integration_status", stale)
    monkeypatch.setattr(chirpstack.ChirpStackManagement, "connect_applications", reconnect)
    rotated = (await client.post(f"{base}/webhook-token", headers=admin.headers)).json()
    assert (rotated["applications_updated"], rotated["applications_error"]) == (1, None)
    assert seen["only"] == {"a1"} and seen["url"].endswith(f"?token={rotated['webhook_token']}")
    assert seen["status_url"] == seen["url"]
    listed = (await client.get(f"{base}/applications", headers=admin.headers)).json()
    assert [a["state"] for a in listed] == ["stale", "other"]

    # the platform refuses: the token is new all the same, and the answer says what is left
    async def refusing(self, url, *, dry_run=False, only=None):
        return [{"application_id": "a1", "name": "smartparks", "outcome": "failed", "error": "no"}]

    monkeypatch.setattr(chirpstack.ChirpStackManagement, "connect_applications", refusing)
    rotated = (await client.post(f"{base}/webhook-token", headers=admin.headers)).json()
    assert (
        rotated["applications_updated"] == 0 and "smartparks: no" in rotated["applications_error"]
    )
    monkeypatch.setattr(chirpstack.ChirpStackManagement, "integration_status", status)
    monkeypatch.setattr(chirpstack.ChirpStackManagement, "connect_applications", connect)

    # a source from before the copy: told to rotate once
    row.credentials_encrypted = encrypt_json({"api_token": "key"})
    await db.commit()
    refused = await client.post(f"{base}/connect-applications", headers=admin.headers)
    assert refused.status_code == 409 and "new token" in refused.text


async def test_quick_setup_completes_the_config_on_save(client, db, monkeypatch):
    """Decision D128: a ChirpStack source saved with the address and a key gets its gRPC
    address and tenant; a key that sees several tenants is refused with the reason."""
    admin = await actor(client, db, superuser=True)
    tenants = [{"id": "t-1", "name": "Smart Parks"}]

    class FakeClient:
        async def list_tenants(self):
            return tenants

    monkeypatch.setattr(chirpstack, "client_for", lambda url, token: FakeClient())
    created = await client.post(
        "/api/v1/data-sources",
        json={
            "name": unique_name("ChirpStack quick"),
            "adapter_key": "chirpstack",
            "config": {"web_url": "https://cs.example.org"},
            "credentials": {"api_token": "key"},
            "channels": {"http": True, "api": True, "mqtt": False},
        },
        headers=admin.headers,
    )
    assert created.status_code == 201, created.text
    config = created.json()["config"]
    # grpc-web through the web address by default (D131), the tenant from the global key
    assert config["api_url"] == "https://cs.example.org" and config["tenant_id"] == "t-1"

    tenants.append({"id": "t-2", "name": "Other"})
    refused = await client.post(
        "/api/v1/data-sources",
        json={
            "name": unique_name("ChirpStack global"),
            "adapter_key": "chirpstack",
            "config": {"web_url": "https://cs.example.org"},
            "credentials": {"api_token": "global"},
            "channels": {"http": True, "api": True},
        },
        headers=admin.headers,
    )
    assert refused.status_code == 422 and "2 tenants" in refused.text

    # a dry run of Connect applications writes nothing and leaves no audit entry
    seen_only: list[set[str] | None] = []

    async def connect(self, url, *, dry_run=False, only=None):
        seen_only.append(only)
        return [
            {
                "application_id": "a1",
                "name": "smartparks",
                "outcome": "connected",
                "urls": [url],
                "before": [],
            }
        ]

    monkeypatch.setattr(chirpstack.ChirpStackManagement, "connect_applications", connect)
    preview = await client.post(
        f"/api/v1/data-sources/{created.json()['id']}/connect-applications",
        params={"dry_run": "true"},
        headers=admin.headers,
    )
    assert preview.status_code == 200 and preview.json()["dry_run"] is True
    from sqlalchemy import func, select

    from shared.models import AuditLog

    count = await db.scalar(
        select(func.count())
        .select_from(AuditLog)
        .where(
            AuditLog.action == "data_source.applications_connected",
            AuditLog.object_id == created.json()["id"],
        )
    )
    assert count == 0
    # applying with a choice writes only those applications
    chosen = await client.post(
        f"/api/v1/data-sources/{created.json()['id']}/connect-applications",
        json={"application_ids": ["a1"]},
        headers=admin.headers,
    )
    assert chosen.status_code == 200 and seen_only[-1] == {"a1"}


async def test_applications_are_listed_and_disconnected(client, db, monkeypatch):
    """Decision D132: the Applications dialog reads the state per application and takes this
    source out of the chosen ones."""
    admin = await actor(client, db, superuser=True)
    created = await client.post(
        "/api/v1/data-sources",
        json={
            "name": unique_name("ChirpStack apps"),
            "adapter_key": "chirpstack",
            "config": {"web_url": "https://cs.example.org", "tenant_id": "t1"},
            "credentials": {"api_token": "key"},
            "channels": {"http": True, "api": True},
        },
        headers=admin.headers,
    )
    assert created.status_code == 201, created.text
    base = f"/api/v1/data-sources/{created.json()['id']}"
    seen: dict[str, object] = {}

    async def status(self, base_url, url=None):
        seen["base"] = base_url
        return [
            {
                "application_id": "a1",
                "name": "one",
                "state": "connected",
                "urls": [base_url],
                "headers": ["X"],
            },
            {
                "application_id": "a2",
                "name": "two",
                "state": "other",
                "urls": ["https://x"],
                "headers": [],
            },
        ]

    async def disconnect(self, base_url, *, only=None):
        seen["only"] = only
        return [{"application_id": "a1", "name": "one", "outcome": "disconnected", "urls": []}]

    monkeypatch.setattr(chirpstack.ChirpStackManagement, "integration_status", status)
    monkeypatch.setattr(chirpstack.ChirpStackManagement, "disconnect_applications", disconnect)
    listed = await client.get(f"{base}/applications", headers=admin.headers)
    assert listed.status_code == 200, listed.text
    assert [(a["name"], a["state"]) for a in listed.json()] == [
        ("one", "connected"),
        ("two", "other"),
    ]
    assert str(seen["base"]).endswith(created.json()["id"])
    gone = await client.post(
        f"{base}/disconnect-applications", json={"application_ids": ["a1"]}, headers=admin.headers
    )
    assert gone.status_code == 200, gone.text
    assert gone.json()["disconnected"] == 1 and seen["only"] == {"a1"}
    empty = await client.post(
        f"{base}/disconnect-applications", json={"application_ids": []}, headers=admin.headers
    )
    assert empty.status_code == 422
