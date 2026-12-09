---
name: fastapi
description: FastAPI conventions of this repo (routers, Pydantic schemas, dependencies, errors). Read when adding or changing an endpoint.
---

# FastAPI in medevac-backend

Project-specific digest of the official FastAPI skill (fastapi/fastapi, `.agents/skills/fastapi`). For
anything not covered here check https://fastapi.tiangolo.com for the installed version (`uv.lock`).

## Layers
`api/v1/<module>.py` (router, `XxxIn`/`XxxOut`, validation) -> `services/` (transaction, state machine,
`db.commit()`) -> `repositories/` (queries, vessel-scope filter). Routers hold no business logic.

## Endpoint shape
```python
router = APIRouter(prefix="/v1", tags=["cases"])
AlarmCenter = Annotated[Principal, Depends(require_role("ALARM_CENTER"))]

@router.post("/cases/{case_id}/actions", summary="Aksi status kasus",
             responses={409: {"description": "CASE_ALREADY_CLAIMED"}})
def case_action(case_id: uuid.UUID, body: CaseActionIn, p: AlarmCenter, db: DbDep) -> ApiResponse[CaseOut]:
    return ok(CaseOut.model_validate(svc.run_action(db, p, case_id, ...)))
```
- Return type `ApiResponse[XxxOut]` (it is the response model); wrap with `ok(...)`. Never return ORM objects.
- Plain `def` (sync SQLAlchemy). Do not use `async def` with blocking DB calls.
- `Annotated[..., Depends(...)]` aliases (`DbDep`, `PrincipalDep`, role aliases). Access = role + vessel scope + assignment, checked server-side.
- Params: `Annotated[str | None, Query(max_length=40)] = None`; headers via `Header(alias="Idempotency-Key")`.
- One HTTP method per function; no `...` defaults; no `RootModel`.
- Pydantic v2: `ConfigDict(from_attributes=True)` on Out models, `Field(examples=[...])`, `AwareDatetime` for input times, `Literal[...]` for enum codes (English).
- Examples for OpenAPI: `Field(examples=...)` or `model_config = ConfigDict(json_schema_extra={"examples": [...]})`.

## Errors
Raise `AppError(status, "UPPER_SNAKE", "pesan Indonesia")` from services; add new codes to TECHNICAL.md §2.
Never `HTTPException` with free text. 401 not logged in, 403 role/scope, 404 (also out-of-scope), 409 conflict, 422 validation/transition.

## After changing an API
`make gen-client`, commit the regenerated `openapi.json` + `schema.d.ts`. Add an authorization test per endpoint.
