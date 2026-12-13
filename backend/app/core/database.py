import os
from dotenv import load_dotenv
from psycopg import ClientCursor
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker, declarative_base

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")
# The legacy requisition decision compares and assigns one parameter to a PostgreSQL enum.
# Client-side binding lets PostgreSQL infer the enum type independently in each context.
engine = create_engine(DATABASE_URL, pool_pre_ping=True, connect_args={"cursor_factory": ClientCursor})
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def ensure_cost_center_materials():
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtext('cost_center_materials'))"))
        # Initialize the defaults once so later authorization changes survive restarts.
        if connection.execute(text("SELECT to_regclass('cost_center_materials')")).scalar() is not None:
            return
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS cost_center_materials (
                cost_center_id UUID NOT NULL REFERENCES cost_centers(cost_center_id) ON DELETE CASCADE,
                material_id UUID NOT NULL REFERENCES catalog_items(material_id) ON DELETE CASCADE,
                created_at TIMESTAMP DEFAULT NOW(),
                PRIMARY KEY (cost_center_id, material_id)
            )
        """))
        connection.execute(text("""
            INSERT INTO cost_center_materials (cost_center_id, material_id)
            SELECT cc.cost_center_id, c.material_id
            FROM (VALUES
                ('20000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000001'),
                ('20000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002'),
                ('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001'),
                ('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003'),
                ('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000004'),
                ('20000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000003'),
                ('20000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000004')
            ) AS seed(center_id, material_id)
            JOIN cost_centers cc ON cc.cost_center_id = CAST(seed.center_id AS uuid)
            JOIN catalog_items c ON c.material_id = CAST(seed.material_id AS uuid)
            ON CONFLICT DO NOTHING
        """))


def ensure_requisition_and_supplier_schema():
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtext('requisition_and_supplier_schema'))"))
        if connection.scalar(text("""
            SELECT atttypid = 'date'::regtype FROM pg_attribute
            WHERE attrelid = 'purchase_requests'::regclass AND attname = 'needed_by_date' AND NOT attisdropped
        """)):
            connection.execute(text("""
                ALTER TABLE purchase_requests ALTER COLUMN needed_by_date TYPE TIMESTAMP
                USING needed_by_date::timestamp
            """))
        if not connection.scalar(text("""
            SELECT 1 FROM pg_attribute
            WHERE attrelid = 'pr_lines'::regclass AND attname = 'cost_center_id' AND NOT attisdropped
        """)):
            connection.execute(text("""
                ALTER TABLE pr_lines ADD COLUMN IF NOT EXISTS
                    cost_center_id UUID REFERENCES cost_centers(cost_center_id)
            """))
        if connection.scalar(text("SELECT to_regclass('supplier_materials')")) is not None:
            return
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS supplier_materials (
                supplier_id UUID NOT NULL REFERENCES suppliers(supplier_id) ON DELETE CASCADE,
                material_id UUID NOT NULL REFERENCES catalog_items(material_id) ON DELETE CASCADE,
                PRIMARY KEY (supplier_id, material_id)
            )
        """))
        connection.execute(text("""
            INSERT INTO supplier_materials (supplier_id, material_id)
            SELECT s.supplier_id, c.material_id
            FROM (VALUES ('SUP-CEB-01', 'MAT-FOOD-001'), ('SUP-CEB-02', 'MAT-CHEM-002'),
                         ('SUP-CEB-03', 'MAT-PKG-003'), ('SUP-CEB-03', 'MAT-MRO-004')) seed(supplier_code, item_code)
            JOIN suppliers s USING (supplier_code)
            JOIN catalog_items c USING (item_code)
            ON CONFLICT DO NOTHING
        """))


def ensure_order_lifecycle_timestamps():
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtext('order_lifecycle_timestamps'))"))
        if connection.scalar(text("""
            SELECT COUNT(*) FROM pg_attribute
            WHERE attrelid = 'purchase_orders'::regclass AND attname IN ('submitted_at', 'approved_at')
              AND NOT attisdropped
        """)) < 2:
            connection.execute(text("""
                ALTER TABLE purchase_orders
                    ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP,
                    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP
            """))


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
