"""Case state machine (TECHNICAL.md §6, HANDOFF_FRONTEND.md §4-§5). Pure: no DB access.

Services lock the row, then call `case_transition` and apply the result in the same transaction.
"""

from typing import Literal

from app.core.errors import AppError

# Web flow (REQUIREMENTS.md §0.1, HANDOFF_FRONTEND.md §4-§5). Codes are English; UI maps labels.
CaseStatus = Literal[
    "NEW", "ASSIGNED", "PENDING_INFORMATION", "ESCALATED", "IN_PROGRESS", "RESOLVED", "CLOSED"
]
Workflow = Literal[
    "ASSESSMENT", "ALARM_REVIEW", "CLINICAL_DECISION", "EVACUATION", "HOSPITAL_HANDOVER", "CLOSED"
]
EvacuationStatus = Literal[
    "NOT_STARTED",
    "AWAITING_CLINICAL_DECISION",
    "REQUESTED",
    "ASSET_ASSIGNED",
    "EN_ROUTE",
    "PATIENT_PICKED_UP",
    "ARRIVED_AT_HOSPITAL",
    "HANDOVER_COMPLETED",
]
CaseAction = Literal[
    "SUBMIT_ASSESSMENT",  # A3 Site Medic
    "CLAIM",  # A5 Alarm Center opens a NEW case
    "RESOLVE",  # A7
    "REQUEST_INFO",  # A8
    "ESCALATE",  # A9 (doctor_id required)
    "PROCEED_EVACUATION",  # A10
    "CLOSE",  # A11 (closure notes required)
    "SUBMIT_CLINICAL",  # A13 doctor
    "UPDATE_EVACUATION",  # A15
    "CONFIRM_HANDOVER",  # A16
    "VERIFY_VESSEL",  # phone/radio intake without a known vessel
    "TAKEOVER",  # API only (HANDOFF §9)
    "REOPEN",  # API only (HANDOFF §9)
]

DECIDABLE = ("ASSIGNED", "IN_PROGRESS")
OPEN = ("ASSIGNED", "PENDING_INFORMATION", "ESCALATED", "IN_PROGRESS", "RESOLVED")

# (action, from) -> (to, workflow). workflow None = derived by `workflow_of` (prototype `Ma()`),
# "" = unchanged (action does not move the status).
CASE_TRANSITIONS: dict[tuple[str, str], tuple[str, str | None]] = {
    ("SUBMIT_ASSESSMENT", "NEW"): ("NEW", "ALARM_REVIEW"),
    ("SUBMIT_ASSESSMENT", "PENDING_INFORMATION"): ("NEW", "ALARM_REVIEW"),
    ("CLAIM", "NEW"): ("ASSIGNED", "ALARM_REVIEW"),
    **{("RESOLVE", s): ("RESOLVED", "ALARM_REVIEW") for s in (*DECIDABLE, "ESCALATED")},
    **{("REQUEST_INFO", s): ("PENDING_INFORMATION", None) for s in DECIDABLE},
    **{("ESCALATE", s): ("ESCALATED", None) for s in DECIDABLE},
    **{("PROCEED_EVACUATION", s): ("IN_PROGRESS", "EVACUATION") for s in DECIDABLE},
    ("CLOSE", "RESOLVED"): ("CLOSED", None),
    # Doctors only get a case through escalation, so the decision is taken while ESCALATED.
    ("SUBMIT_CLINICAL", "ESCALATED"): ("IN_PROGRESS", "EVACUATION"),
    **{("UPDATE_EVACUATION", s): (s, "") for s in (*OPEN, "NEW")},
    ("CONFIRM_HANDOVER", "IN_PROGRESS"): ("RESOLVED", "HOSPITAL_HANDOVER"),
    **{("VERIFY_VESSEL", s): (s, "") for s in (*OPEN, "NEW")},
    **{("TAKEOVER", s): (s, "") for s in OPEN},
    # TODO(SOP): who may REOPEN (Alarm Center only, or PJ Klinik too) is an open decision.
    ("REOPEN", "CLOSED"): ("ASSIGNED", "ALARM_REVIEW"),
}

REASON_REQUIRED: frozenset[str] = frozenset({"TAKEOVER", "CLOSE", "REOPEN"})

# Who runs which action (role is checked again here, not only at the router).
ACTION_ROLES: dict[str, str] = {
    "SUBMIT_ASSESSMENT": "SITE_MEDIC",
    "SUBMIT_CLINICAL": "DOCTOR",
}  # every other action: ALARM_CENTER


def workflow_of(status: str, prev: str) -> str:
    """= prototype `Ma()`: the workflow a status lands in, given the previous workflow."""
    match status:
        case "NEW" | "PENDING_INFORMATION":
            return "ASSESSMENT"
        case "ASSIGNED":
            return "ALARM_REVIEW"
        case "ESCALATED":
            return "CLINICAL_DECISION"
        case "IN_PROGRESS":
            return "HOSPITAL_HANDOVER" if prev == "HOSPITAL_HANDOVER" else "EVACUATION"
        case "RESOLVED":
            return "ALARM_REVIEW" if prev in ("ASSESSMENT", "ALARM_REVIEW") else "HOSPITAL_HANDOVER"
    return "CLOSED"


def case_transition(action: str, status: str, workflow: str) -> tuple[str, str]:
    """Return (status, workflow) after `action`, or 422 INVALID_TRANSITION."""
    hit = CASE_TRANSITIONS.get((action, status))
    if hit is None:
        raise AppError(
            422, "INVALID_TRANSITION", f"Aksi {action} tidak dapat dilakukan pada status {status}"
        )
    to, wf = hit
    if wf == "":  # status unchanged: keep the workflow
        return to, workflow
    return to, wf or workflow_of(to, workflow)


def editable_by_site_medic(status: str, workflow: str) -> bool:
    return status == "PENDING_INFORMATION" or (status == "NEW" and workflow == "ASSESSMENT")


# ---------------------------------------------------------------- doctor assignment
# docs/schema/sm-penugasan-dokter.png. ASSIGN is not a row transition (it creates the row).
ACTIVE_ASSIGNMENT = ("ASSIGNED", "ACCEPTED", "IN_CONSULTATION")

AssignmentAction = Literal["ACCEPT", "DECLINE", "START_CONSULT", "COMPLETE", "REASSIGN"]

ASSIGNMENT_TRANSITIONS: dict[tuple[str, str], str] = {
    ("ACCEPT", "ASSIGNED"): "ACCEPTED",
    ("DECLINE", "ASSIGNED"): "REJECTED",
    ("START_CONSULT", "ACCEPTED"): "IN_CONSULTATION",
    ("COMPLETE", "IN_CONSULTATION"): "COMPLETED",
    ("REASSIGN", "ASSIGNED"): "REASSIGNED",
    ("REASSIGN", "ACCEPTED"): "REASSIGNED",
    ("REASSIGN", "IN_CONSULTATION"): "REASSIGNED",
}

# Who may run which action: the assigned doctor responds, Alarm Center reassigns.
DOCTOR_ACTIONS: frozenset[str] = frozenset({"ACCEPT", "DECLINE", "START_CONSULT", "COMPLETE"})
ASSIGNMENT_REASON_REQUIRED: frozenset[str] = frozenset({"DECLINE", "REASSIGN"})


def assignment_transition(action: str, status: str) -> str:
    to = ASSIGNMENT_TRANSITIONS.get((action, status))
    if to is None:
        raise AppError(
            422, "INVALID_TRANSITION", f"Aksi {action} tidak dapat dilakukan pada status {status}"
        )
    return to


# ---------------------------------------------------------------- vital recording
# docs/specs/VITAL_RECORDING.md "Status perekaman". START creates the RUNNING row; the rest end it.
RecordingStatus = Literal["RUNNING", "COMPLETED", "STOPPED"]
RecordingAction = Literal["COMPLETE", "STOP", "AUTO_STOP"]

RECORDING_TRANSITIONS: dict[tuple[str, str], str] = {
    ("COMPLETE", "RUNNING"): "COMPLETED",  # system: planned end reached
    ("STOP", "RUNNING"): "STOPPED",  # Alarm Center / accepted doctor, reason required
    ("AUTO_STOP", "RUNNING"): "STOPPED",  # system: Site Medic ended the monitor session
}

# Doctor may start/stop only after accepting (user decision 9 Dec): an ASSIGNED doctor still reads
# a recording Alarm Center already started.
RECORDING_DOCTOR_STATUSES = ("ACCEPTED", "IN_CONSULTATION")


def recording_transition(action: str, status: str) -> str:
    to = RECORDING_TRANSITIONS.get((action, status))
    if to is None:
        raise AppError(
            422, "INVALID_TRANSITION", f"Perekaman tidak dapat di-{action} pada status {status}"
        )
    return to
