"""Case state machine (TECHNICAL.md §6, docs/schema/sm-kasus.png). Pure: no DB access.

Services lock the row, then call `case_transition` and apply the result in the same transaction.
"""

from typing import Literal

from app.core.errors import AppError

CaseStatus = Literal["NEW_REPORT", "AWAITING_PIC", "IN_PROGRESS", "READY_TO_CLOSE", "CLOSED"]
CaseAction = Literal[
    "VERIFY_VESSEL",
    "CLAIM",
    "TAKEOVER",
    "CHANGE_PRIORITY",
    "MARK_READY",
    "CLOSE",
    "REOPEN",
    "RESUME",
]

# (action, from) -> to. Missing pair = INVALID_TRANSITION.
CASE_TRANSITIONS: dict[tuple[str, str], str] = {
    ("VERIFY_VESSEL", "NEW_REPORT"): "AWAITING_PIC",
    ("CLAIM", "AWAITING_PIC"): "IN_PROGRESS",
    ("TAKEOVER", "IN_PROGRESS"): "IN_PROGRESS",
    ("CHANGE_PRIORITY", "IN_PROGRESS"): "IN_PROGRESS",
    ("MARK_READY", "IN_PROGRESS"): "READY_TO_CLOSE",
    ("RESUME", "READY_TO_CLOSE"): "IN_PROGRESS",
    ("CLOSE", "READY_TO_CLOSE"): "CLOSED",
    # TODO(SOP): who may REOPEN (Alarm Center only, or PJ Klinik too) is an open decision.
    ("REOPEN", "CLOSED"): "IN_PROGRESS",
}

REASON_REQUIRED: frozenset[str] = frozenset(
    {"TAKEOVER", "CHANGE_PRIORITY", "CLOSE", "REOPEN", "RESUME"}
)


def case_transition(action: str, status: str) -> str:
    to = CASE_TRANSITIONS.get((action, status))
    if to is None:
        raise AppError(
            422, "INVALID_TRANSITION", f"Aksi {action} tidak dapat dilakukan pada status {status}"
        )
    return to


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
