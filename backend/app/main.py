from contextlib import asynccontextmanager

from fastapi import FastAPI, Depends, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from sqlalchemy import text

from app.core.database import (ensure_auth_schema, ensure_cost_center_materials, ensure_order_lifecycle_timestamps,
                               ensure_requisition_and_supplier_schema, get_db)
from app.routes import admin_users, auth, history, inventory, master_data, purchasing, receiving, requisition, uploads

@asynccontextmanager
async def lifespan(app: FastAPI):
    ensure_auth_schema()
    ensure_cost_center_materials()
    ensure_requisition_and_supplier_schema()
    ensure_order_lifecycle_timestamps()
    yield


app = FastAPI(title="SAI System API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    # Never echo a password, token or the submitted body in validation responses.
    if request.url.path.startswith(("/api/v1/auth/", "/api/v1/admin/users")):
        return JSONResponse(status_code=422, content={"detail": [
            {"loc": err["loc"], "msg": err["msg"]} for err in exc.errors()
        ]})
    return await request_validation_exception_handler(request, exc)


app.include_router(auth.router)
app.include_router(admin_users.router)
app.include_router(requisition.router)
app.include_router(master_data.router)
app.include_router(master_data.dashboard_router)
app.include_router(purchasing.router)
app.include_router(receiving.router)
app.include_router(inventory.router)
app.include_router(uploads.router)
app.include_router(history.router)

uploads.COMPLIANCE_DIR.mkdir(parents=True, exist_ok=True)


@app.get("/api/v1/health")
def health_check(db: Session = Depends(get_db)):
    db.execute(text("SELECT 1"))
    return {"status": "ok", "database": "connected"}
