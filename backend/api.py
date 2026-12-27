import logging
from contextlib import asynccontextmanager
from typing import Literal
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from registry import Registry
from production_engines import RETIRED_LOCAL_MODELS
from database import ProjectError
from project_api import MAX_DRAFT_BYTES, ProjectServices, project_routes
from schemas import (Capability, EngineRecord, Envelope, Hardware, Health, Id, ModelLicenses,
                     ModelRecord, StorageReport, StrictModel, SystemInfo)
from security import authenticated
from storage import Storage
from system_info import hardware, os_info, probe_hardware

log = logging.getLogger("voxora")
ERRORS = {400: ("revision_required", "Specify an exact model revision."),
          401: ("unauthorized", "A valid session is required."),
          404: ("not_found", "The requested resource does not exist."),
          405: ("method_not_allowed", "The requested method is not supported."),
          422: ("invalid_request", "One or more request fields are invalid."),
          500: ("internal_error", "The backend could not complete this request.")}


def error(status):
    code, message = ERRORS.get(status, ERRORS[500])
    headers = {"WWW-Authenticate": "Bearer"} if status == 401 else None
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status, headers=headers)


def create_app(token: str, storage: Storage, registry: Registry, services: ProjectServices | None = None,
               *, production_enabled=False):
    if services is None and production_enabled:
        from file_production import FileServices
        from storage import safe_child
        services = FileServices(safe_child(storage.root, "work"))
    services = services or ProjectServices(storage.paths["projects"])
    from production import Production
    if hasattr(services.projects, "sessions"):
        from file_production import FileProduction
        production = FileProduction(services, storage, registry) if production_enabled else None
    else:
        production = Production(services, storage, registry) if production_enabled else None

    @asynccontextmanager
    async def lifespan(_app):
        services.start()
        if services.problem:
            log.error("projects.startup_failed code=%s", services.problem)
        elif production:
            production.start()
        try:
            yield
        finally:
            if production:
                production.close()
            services.database.close()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False, lifespan=lifespan)
    app.include_router(project_routes(services, production))
    hardware_probe = probe_hardware()
    log.info("hardware.detected cpu=%s gpu_count=%s", bool(hardware_probe[0]),
             len(hardware_probe[1]) if hardware_probe[1] is not None else "unknown")

    @app.middleware("http")
    async def require_session(request: Request, call_next):
        if not authenticated(request.headers.get("authorization", ""), token):
            log.warning("security.unauthorized")
            return error(401)
        if request.method in {"POST", "PUT", "PATCH", "DELETE"} and request.url.path.startswith(
            ("/api/v1/projects", "/api/v1/tasks", "/api/v1/voices", "/api/v1/production", "/api/v1/licenses")
        ):
            length = request.headers.get("content-length", "0")
            if (not length.isascii() or not length.isdecimal() or len(length) > 9
                    or int(length) > MAX_DRAFT_BYTES or request.headers.get("transfer-encoding")):
                return JSONResponse({"error": {"code": "payload_too_large", "message": "Request size exceeds the limit."}},
                                    status_code=413)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_request, exc):
        return error(exc.status_code)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request, _exc):
        return error(422)

    from file_state import Conflict

    @app.exception_handler(Conflict)
    async def file_conflict(_request, _exc):
        return JSONResponse({"error":{"code":"save_conflict","message":"The file or session changed."}}, status_code=409)

    @app.exception_handler(ProjectError)
    async def project_error(request, exc):
        if exc.status >= 500:
            log.warning("projects.request_failed operation=%s code=%s",
                        getattr(request.scope.get("route"), "name", "unknown"), exc.code)
        return JSONResponse({"error": {"code": exc.code, "message": "The project operation could not be completed."}},
                            status_code=exc.status)

    @app.exception_handler(Exception)
    async def internal_error(_request, exc):
        log.error("api.failure type=%s", type(exc).__name__)
        return error(500)

    @app.get("/api/v1/health", response_model=Envelope[Health])
    def health():
        return {"data": Health()}

    @app.get("/api/v1/system/info", response_model=Envelope[SystemInfo])
    def information():
        return {"data": os_info()}

    @app.get("/api/v1/system/hardware", response_model=Envelope[Hardware])
    def detected_hardware():
        return {"data": hardware(hardware_probe)}

    @app.get("/api/v1/system/storage", response_model=Envelope[StorageReport])
    def storage_report():
        return {"data": storage.report()}

    from release_policy import retained

    def unavailable(engine_id, model=None, revision=None):
        return engine_id in RETIRED_LOCAL_MODELS or (
            hasattr(services.projects, "sessions") and (production is None or not retained(engine_id, model, revision)))

    @app.get("/api/v1/engines/categories", response_model=Envelope[list[Capability]])
    def categories():
        return {"data": list(Capability)}

    @app.get("/api/v1/engines", response_model=Envelope[list[EngineRecord]])
    def engines(capability: Capability | None = None):
        return {"data": [item for item in registry.engines.values()
                         if not unavailable(item.id) and (capability is None or capability in item.capabilities)]}

    @app.get("/api/v1/engines/{engine_id}", response_model=Envelope[EngineRecord])
    def engine(engine_id: Id):
        item = registry.engines.get(engine_id)
        if item is None or unavailable(engine_id):
            raise HTTPException(404)
        return {"data": item}

    @app.get("/api/v1/models", response_model=Envelope[list[ModelRecord]])
    def models(capability: Capability | None = None):
        return {"data": [item if not hasattr(services.projects, "sessions") or production.permits(item.engine_id, item.id, item.revision)
                         else item.model_copy(update={"ready": False, "installed": False, "package_selectable": False})
                         for item in registry.models.copy().values()
                         if item.id not in RETIRED_LOCAL_MODELS and not unavailable(item.engine_id, item.id, item.revision)
                         and (capability is None or capability in item.capabilities)]}

    def find_model(model_id, revision):
        try:
            item = registry.model(model_id, revision)
        except ValueError:
            raise HTTPException(400) from None
        if item is None or unavailable(item.engine_id, item.id, item.revision):
            raise HTTPException(404)
        return item

    @app.get("/api/v1/models/{model_id}", response_model=Envelope[ModelRecord])
    def model(model_id: Id, revision: Id | None = Query(None)):
        item = find_model(model_id, revision)
        if item.id in RETIRED_LOCAL_MODELS or item.engine_id in RETIRED_LOCAL_MODELS:
            raise HTTPException(404)
        return {"data": item}

    @app.get("/api/v1/licenses/{model_id}", response_model=Envelope[ModelLicenses])
    def licenses(model_id: Id, revision: Id | None = Query(None)):
        return {"data": registry.licenses(find_model(model_id, revision))}

    class LicenseAcceptance(StrictModel):
        revision: Id
        notice_version: Id
        accepted: Literal[True]

    @app.put("/api/v1/licenses/{model_id}", response_model=Envelope[ModelLicenses])
    def accept_license(model_id: Id, body: LicenseAcceptance):
        find_model(model_id, body.revision)
        try:
            result = registry.acknowledge_license(storage.paths["settings"], model_id, body.revision, body.notice_version)
        except ValueError:
            raise ProjectError("license_notice_changed", 409) from None
        return {"data": result}

    return app
