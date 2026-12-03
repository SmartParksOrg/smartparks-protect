import asyncio

import pytest

from shared.enums import Role
from tests.api.conftest import PASSWORD, actor, create_invitation, create_project, login
from tests.conftest import unique_name

pytestmark = pytest.mark.asyncio


async def test_register_with_invitation_creates_membership(client, db):
    project = await create_project(db)
    email = f"{unique_name('invitee')}@example.org"
    invitation = await create_invitation(db, email=email, project=project, role=Role.PROJECT_ADMIN)

    info = await client.get("/api/v1/auth/invitation", params={"token": invitation.token})
    assert info.status_code == 200
    assert info.json()["project_name"] == project.name

    response = await client.post(
        "/api/v1/auth/register",
        json={"token": invitation.token, "password": PASSWORD, "full_name": "Test Person"},
    )
    assert response.status_code == 201, response.text
    assert response.json()["email"] == email
    assert response.json()["is_verified"] is True

    token = await login(client, email)
    me = await client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["is_superuser"] is False

    reused = await client.post(
        "/api/v1/auth/register", json={"token": invitation.token, "password": PASSWORD}
    )
    assert reused.status_code == 410


async def test_server_admin_invitation_sets_superuser(client, db):
    email = f"{unique_name('admin')}@example.org"
    invitation = await create_invitation(db, email=email, server_admin=True)
    response = await client.post(
        "/api/v1/auth/register", json={"token": invitation.token, "password": PASSWORD}
    )
    assert response.status_code == 201
    assert response.json()["is_superuser"] is True


async def test_expired_and_unknown_invitations(client, db):
    expired = await create_invitation(db, email="x@example.org", server_admin=True, expired=True)
    assert (
        await client.get("/api/v1/auth/invitation", params={"token": expired.token})
    ).status_code == 410
    assert (
        await client.get("/api/v1/auth/invitation", params={"token": "nope" * 5})
    ).status_code == 404


async def test_short_password_is_rejected(client, db):
    invitation = await create_invitation(db, email="short@example.org", server_admin=True)
    response = await client.post(
        "/api/v1/auth/register", json={"token": invitation.token, "password": "short"}
    )
    assert response.status_code == 422


async def test_password_change_invalidates_other_sessions(client, db):
    person = await actor(client, db)
    other_session_token = await login(client, person.user.email)
    await asyncio.sleep(1.1)  # JWT iat has whole seconds; the change must land in a later second

    response = await client.post(
        "/api/v1/auth/change-password",
        json={"current_password": PASSWORD, "new_password": "another-good-password"},
        headers=person.headers,
    )
    assert response.status_code == 200, response.text
    fresh_token = response.json()["access_token"]

    assert (
        await client.get(
            "/api/v1/users/me", headers={"Authorization": f"Bearer {other_session_token}"}
        )
    ).status_code == 401
    assert (
        await client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {fresh_token}"})
    ).status_code == 200
    assert await login(client, person.user.email, "another-good-password")


async def test_wrong_password_and_anonymous(client, db):
    person = await actor(client, db)
    bad = await client.post(
        "/api/v1/auth/login", data={"username": person.user.email, "password": "wrong-password"}
    )
    assert bad.status_code == 400
    assert (await client.get("/api/v1/users/me")).status_code == 401


async def test_preferences_are_kept_per_user_and_bounded(client, db):
    from tests.api.conftest import actor

    person = await actor(client, db)
    h = person.headers
    saved = await client.patch(
        "/api/v1/users/me",
        json={"preferences": {"map_layers": {"p1": {"hidden_groups": ["g1"]}}}},
        headers=h,
    )
    assert saved.status_code == 200, saved.text
    me = (await client.get("/api/v1/users/me", headers=h)).json()
    assert me["preferences"] == {"map_layers": {"p1": {"hidden_groups": ["g1"]}}}
    too_big = await client.patch(
        "/api/v1/users/me", json={"preferences": {"blob": "x" * 40_000}}, headers=h
    )
    assert too_big.status_code == 422
    other = await actor(client, db)
    assert (await client.get("/api/v1/users/me", headers=other.headers)).json()["preferences"] == {}


def test_preferences_bound_is_measured_compactly():
    """Decision D392: the browser trims the document by its compact JSON length, so the server
    measures the same way; a document of 31.5 KB compact passed through the old measure's
    spaces as 32.4 KB and was refused while the browser saw room."""
    from protect_api.auth.schemas import PREFERENCES_MAX_BYTES, UserUpdate

    ids = [f"00000000-0000-0000-0000-{n:012d}" for n in range(830)]
    document = {"map_layers": {"all": {"shown_devices": ids}}, "theme": "dark"}
    import json

    compact = len(json.dumps(document, separators=(",", ":")))
    assert compact < PREFERENCES_MAX_BYTES < len(json.dumps(document))
    assert UserUpdate(preferences=document).preferences == document
    too_big = {"map_layers": {"all": {"shown_devices": ids + ids[:60]}}}
    with pytest.raises(ValueError):
        UserUpdate(preferences=too_big)


class _Mailbox:
    """Stands in for the mailer and keeps what it was asked to send."""

    def __init__(self) -> None:
        self.resets: list[tuple[str, str]] = []
        self.invitations: list[str] = []

    async def send_password_reset(self, to: str, token: str) -> bool:
        self.resets.append((to, token))
        return True

    async def send_invitation(self, to: str, token: str, **_: object) -> bool:
        self.invitations.append(to)
        return True


@pytest.fixture
def mailbox(monkeypatch):
    box = _Mailbox()
    monkeypatch.setattr("protect_api.auth.manager.get_mailer", lambda: box)
    monkeypatch.setattr("protect_api.routers.projects.get_mailer", lambda: box)
    return box


async def test_a_forgotten_password_is_reset_from_the_sign_in_page(client, db, mailbox):
    """The whole way a person takes who forgot a password (Tim, 2026-12-03): the request from
    the sign-in page mails a link to the registered address, however the address was typed;
    the link sets a new password, the old one and the old sessions end, the link works once.
    An address without an account gets the same answer and no mail."""
    person = await actor(client, db)
    email = person.user.email

    asked = await client.post("/api/v1/auth/forgot-password", json={"email": email.upper()})
    assert asked.status_code == 202, asked.text
    assert [to for to, _ in mailbox.resets] == [email]
    token = mailbox.resets[0][1]
    unknown = await client.post(
        "/api/v1/auth/forgot-password", json={"email": f"{unique_name('nobody')}@example.org"}
    )
    assert unknown.status_code == 202 and len(mailbox.resets) == 1

    short = await client.post("/api/v1/auth/reset-password", json={"token": token, "password": "x"})
    assert short.status_code == 400
    await asyncio.sleep(1.1)  # the stamp is in whole seconds; a token of the same second stands
    new_password = "a-new-horse-battery"
    done = await client.post(
        "/api/v1/auth/reset-password", json={"token": token, "password": new_password}
    )
    assert done.status_code == 200, done.text

    old = await client.post("/api/v1/auth/login", data={"username": email, "password": PASSWORD})
    assert old.status_code == 400
    assert (await client.get("/api/v1/users/me", headers=person.headers)).status_code == 401
    fresh = await login(client, email, new_password)
    me = await client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {fresh}"})
    assert me.status_code == 200
    again = await client.post(
        "/api/v1/auth/reset-password", json={"token": token, "password": "another-horse-1"}
    )
    assert again.status_code == 400


async def test_an_existing_account_gets_no_invitation(client, db, mailbox):
    """coordinator@africat.org on dev (Tim, 2026-12-03, decision D453): she forgot her
    password and a fresh invitation from the project's Members page was accepted and mailed,
    with a registration link that can never work. An address with an account is refused, as a
    member and as a stranger to the project, and the member's row sends the reset link."""
    from sqlalchemy import func, select

    from shared.models import Invitation, ProjectMembership
    from tests.api.conftest import add_member, create_user, project_actor

    project = await create_project(db)
    admin = await project_actor(client, db, project, Role.PROJECT_ADMIN)
    member = await create_user(db)
    await add_member(db, member, project, Role.PROJECT_VIEWER)
    stranger = await create_user(db)
    base = f"/api/v1/projects/{project.id}"

    for user, words in ((member, "is a member of this project"), (stranger, "add the account")):
        refused = await client.post(
            f"{base}/invitations",
            json={"email": user.email.upper(), "role": "project-viewer"},
            headers=admin.headers,
        )
        assert refused.status_code == 409, refused.text
        assert words in refused.json()["detail"]
    assert mailbox.invitations == []
    assert await db.scalar(select(func.count()).select_from(Invitation)) is not None
    assert (
        await db.scalar(
            select(func.count())
            .select_from(Invitation)
            .where(Invitation.email.in_([member.email, stranger.email]))
        )
        == 0
    )
    # the account joins the project as a member instead
    added = await client.post(
        f"{base}/members",
        json={"email": stranger.email, "role": "project-viewer"},
        headers=admin.headers,
    )
    assert added.status_code == 201, added.text
    # someone without an account is invited as before
    invited = await client.post(
        f"{base}/invitations",
        json={"email": f"{unique_name('new')}@example.org", "role": "project-viewer"},
        headers=admin.headers,
    )
    assert invited.status_code == 201 and len(mailbox.invitations) == 1

    # the reset link for a member who cannot sign in, from whoever manages the members
    membership_id = await db.scalar(
        select(ProjectMembership.id).where(
            ProjectMembership.user_id == member.id, ProjectMembership.project_id == project.id
        )
    )
    sent = await client.post(
        f"{base}/members/{membership_id}/password-reset", headers=admin.headers
    )
    assert sent.status_code == 202, sent.text
    assert [to for to, _ in mailbox.resets] == [member.email]
    viewer = await project_actor(client, db, project, Role.PROJECT_VIEWER)
    denied = await client.post(
        f"{base}/members/{membership_id}/password-reset", headers=viewer.headers
    )
    assert denied.status_code == 403
    other = await create_project(db)
    elsewhere = await project_actor(client, db, other, Role.PROJECT_ADMIN)
    wrong = await client.post(
        f"/api/v1/projects/{other.id}/members/{membership_id}/password-reset",
        headers=elsewhere.headers,
    )
    assert wrong.status_code == 404


async def test_an_old_invitation_for_an_address_with_an_account_says_what_to_do(client, db):
    """An invitation still open for an address that has an account by now: the registration
    page is told so before it shows a form, and registering is refused with the same words."""
    from tests.api.conftest import create_user

    user = await create_user(db)
    invitation = await create_invitation(db, email=user.email, server_admin=False)
    info = await client.get("/api/v1/auth/invitation", params={"token": invitation.token})
    assert info.status_code == 409
    assert "Forgot your password?" in info.json()["detail"]
    refused = await client.post(
        "/api/v1/auth/register", json={"token": invitation.token, "password": PASSWORD}
    )
    assert refused.status_code == 409
