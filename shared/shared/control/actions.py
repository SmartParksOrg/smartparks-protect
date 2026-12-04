"""Control action definitions (architecture 17.3, decision D49).

A driver declares its actions as `ControlAction` objects: a stable key, typed parameters as a
Pydantic model (exported as JSON schema for the UI and rules), the permission and confirmation
policy, the connectivity capability the route must have, an encoder that turns parameters into
a protocol payload, and an optional interpreter that recognises the device's response in later
decoded records. Definitions are code and carry a `schema_version`; a command stores the version
it was created with.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, ConfigDict

from shared.device_drivers.base import DecodedRecords
from shared.permissions import Permission

DEFAULT_EXPIRY_SECONDS = 24 * 3600


class ConfirmationPolicy(StrEnum):
    NONE = "none"  # runs at once
    CONFIRM = "confirm"  # the UI asks the user to confirm
    PRIVILEGED = "privileged"  # high-impact permission plus confirmation (architecture 27.6)


class NoParameters(BaseModel):
    model_config = ConfigDict(extra="forbid")


@dataclass(frozen=True, slots=True)
class EncodedCommand:
    """What the adapter delivers: the payload and its transport options."""

    payload: bytes
    f_port: int
    confirmed: bool = False
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class CommandResult:
    """The device's answer as the driver reads it from decoded records."""

    confirmed: bool
    detail: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class ResponseContext:
    """What an interpreter sees: the records decoded from one later source event, the event
    type, the parameters the command was created with, the bytes it was sent as and the
    firmware the device reports."""

    event_type: str
    records: DecodedRecords
    parameters: dict[str, Any]
    payload_hex: str | None = None
    firmware_version: str | None = None


class RiskLevel(StrEnum):
    """What sending an action over the air can cost (decision D443)."""

    SAFE = "safe"
    CAUTION = "caution"  # costs battery, data or credits
    CUT_OFF = "cut_off"  # can make the device unreachable
    DESTRUCTIVE = "destructive"  # erases data or settings


#: The classes nobody sends over the air without typing the device's name (decision D448).
HIGH_RISK = frozenset({RiskLevel.CUT_OFF, RiskLevel.DESTRUCTIVE})


@dataclass(frozen=True, slots=True)
class Risk:
    level: RiskLevel
    why: str


@dataclass(frozen=True, slots=True)
class EncodeContext:
    """What an encoder knows about the device the command is for: the firmware it reported,
    for a driver whose wire format depends on it (OpenCollar's settings since 7.4, decision
    D346). Unknown is None, and a driver reads that as the newest."""

    firmware_version: str | None = None


Encoder = Callable[[BaseModel, EncodeContext], EncodedCommand]
Interpreter = Callable[[ResponseContext], CommandResult | None]
RiskOf = Callable[[BaseModel], Risk]
#: The names a parameter may take on a device of this firmware: per parameter a list of
#: `{"const": name, "title": ..., "description": ...}`, so a form offers a list to pick from
#: instead of a field to type in (Tim, 2026-12-04).
Choices = Callable[[str | None], dict[str, list[dict[str, Any]]]]

#: Why an action cannot be sent to a device of this firmware over this channel, or None
#: (firmware, channel): a command an older release does not have is not offered.
Unavailable = Callable[[str | None, str | None], str | None]


@dataclass(frozen=True, slots=True)
class Quick:
    """An action offered on the live map's panels (decision D463): where it stands among
    the others, the name of its icon, two words for it, and its tone (`safe`, `costly` for
    what costs the device much, `danger` for what cannot be undone)."""

    order: int
    icon: str
    label: str
    tone: str = "safe"


#: The action and parameters of a command Protect sends by itself after this one.
FollowUp = Callable[[BaseModel], tuple[str, dict[str, Any]] | None]


@dataclass(frozen=True, slots=True)
class ControlAction:
    key: str
    label: str
    description: str
    parameters: type[BaseModel]
    encode: Encoder
    permission: Permission = Permission.DEVICES_CONTROL
    confirmation: ConfirmationPolicy = ConfirmationPolicy.CONFIRM
    required_capability: str = "downlink"
    interpret: Interpreter | None = None
    expiry_seconds: int = DEFAULT_EXPIRY_SECONDS
    schema_version: int = 1
    #: Behind the downlink gate (decision D447): only on test devices until a server opens it.
    gated: bool = False
    #: The risk of the action, or of these parameters when it depends on them (decision D443).
    risk: Risk | None = None
    risk_of: RiskOf | None = None
    #: A command Protect queues itself once this one is with the network (decision D445).
    follow_up: FollowUp | None = None
    #: Whether an automation may send it.
    automation: bool = True
    #: Shown in the short list of everyday commands rather than only to experts.
    curated: bool = False
    #: For server admins only, whatever the project role (decision D442).
    expert: bool = False
    #: The names its parameters may take on a device, by the firmware it reported.
    choices: Choices | None = None
    #: Why it cannot be sent to a device of a firmware over a channel, when it cannot.
    unavailable: Unavailable | None = None
    #: Offered on the live map's panels, as one of a few commands picked with a tap.
    quick: Quick | None = None
    #: A person confirms it by pressing and holding, with the high-impact permission; the
    #: gate then asks no typed name and does not hold it back in the test phase (D463).
    held: bool = False

    def risk_for(self, params: BaseModel) -> Risk | None:
        return self.risk_of(params) if self.risk_of is not None else self.risk

    def parameters_schema(self, firmware: str | None = None) -> dict[str, Any]:
        """The parameters as a JSON schema. An action with `choices` gets them as `oneOf` on
        the parameter, for the firmware given; a parameter without a choice stays free."""
        schema = self.parameters.model_json_schema()
        if self.choices is not None:
            for name, options in self.choices(firmware).items():
                if options and name in schema.get("properties", {}):
                    schema["properties"][name]["oneOf"] = options
        return schema

    def describe(self, firmware: str | None = None) -> dict[str, Any]:
        return {
            "key": self.key,
            "label": self.label,
            "description": self.description,
            "parameters_schema": self.parameters_schema(firmware),
            "permission": self.permission.value,
            "confirmation": self.confirmation.value,
            "required_capability": self.required_capability,
            "confirms": self.interpret is not None,
            "gated": self.gated,
            "curated": self.curated,
            "expert": self.expert,
            "risk": self.risk.level.value if self.risk else None,
            "risk_why": self.risk.why if self.risk else None,
            "schema_version": self.schema_version,
            "quick": (
                {
                    "order": self.quick.order,
                    "icon": self.quick.icon,
                    "label": self.quick.label,
                    "tone": self.quick.tone,
                }
                if self.quick
                else None
            ),
        }


def actions_of(driver: Any) -> dict[str, ControlAction]:
    """The actions a driver declares; drivers without control declare none."""
    actions = getattr(driver, "control_actions", None)
    return dict(actions) if actions else {}
