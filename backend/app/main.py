from contextlib import asynccontextmanager

from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session
from sqlalchemy import text

from app.core.database import (ensure_cost_center_materials, ensure_order_lifecycle_timestamps,
                               ensure_requisition_and_supplier_schema, get_db)
from app.routes import history, inventory, master_data, purchasing, receiving, requisition, uploads

@asynccontextmanager
async def lifespan(app: FastAPI):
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

app.include_router(requisition.router)
app.include_router(master_data.router)
app.include_router(master_data.dashboard_router)
app.include_router(purchasing.router)
app.include_router(receiving.router)
app.include_router(inventory.router)
app.include_router(uploads.router)
app.include_router(history.router)

uploads.COMPLIANCE_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=uploads.UPLOADS_DIR), name="uploads")


@app.get("/api/v1/health")
def health_check(db: Session = Depends(get_db)):
    user_count = db.execute(text("SELECT COUNT(*) FROM users")).scalar()
    return {
        "status": "ok",
        "database": "connected",
        "seeded_users": user_count,
    }
