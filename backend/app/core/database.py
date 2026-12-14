import os
from pathlib import Path
from dotenv import load_dotenv
from psycopg import ClientCursor
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker, declarative_base

load_dotenv(Path(__file__).resolve().parents[2] / ".env")

DATABASE_URL = os.getenv("DATABASE_URL")
# The legacy requisition decision compares and assigns one parameter to a PostgreSQL enum.
# Client-side binding lets PostgreSQL infer the enum type independently in each context.
engine = create_engine(DATABASE_URL, pool_pre_ping=True, hide_parameters=True, connect_args={"cursor_factory": ClientCursor})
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
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS supplier_materials (
                supplier_id UUID NOT NULL REFERENCES suppliers(supplier_id) ON DELETE CASCADE,
                material_id UUID NOT NULL REFERENCES catalog_items(material_id) ON DELETE CASCADE,
                PRIMARY KEY (supplier_id, material_id)
            )
        """))
        seed_sample_suppliers(connection)


def seed_sample_suppliers(connection):
    # Match by business code so existing installations keep their IDs and approval decisions.
    connection.execute(text("""
        INSERT INTO suppliers (supplier_id, supplier_code, name, contact_email, payment_terms, is_approved_vendor, is_active)
        VALUES
          ('50000000-0000-4000-8000-000000000001', 'SUP-CEB-01', 'Visayas Food Ingredients Corp.', 'sales@visayasfood.sai.local', 'NET_30', TRUE, TRUE),
          ('50000000-0000-4000-8000-000000000002', 'SUP-CEB-02', 'Mactan Industrial Chemicals Inc.', 'orders@mactanchem.sai.local', 'NET_30', TRUE, TRUE),
          ('50000000-0000-4000-8000-000000000003', 'SUP-CEB-03', 'Queen City Packaging Solutions', 'quotes@qcpackaging.sai.local', 'NET_15', TRUE, TRUE),
          ('50000000-0000-4000-8000-000000000004', 'SUP-CEB-04', 'Cebu BioSafe & Hygiene Supply Co.', 'sales@cebubiosafe.sai.local', 'NET_30', TRUE, TRUE),
          ('50000000-0000-4000-8000-000000000005', 'SUP-CEB-05', 'Pacific PureLab & Food Grade Solutions', 'quotes@pacificpurelab.sai.local', 'NET_30', TRUE, TRUE),
          ('50000000-0000-4000-8000-000000000006', 'SUP-CEB-06', 'Lapu-Lapu Industrial & MRO Trading', 'orders@lapulapumro.sai.local', 'NET_30', TRUE, TRUE),
          ('50000000-0000-4000-8000-000000000007', 'SUP-CEB-07', 'Central Visayas Corrugated & Mill Supply', 'sales@cvcorrugated.sai.local', 'NET_15', TRUE, TRUE),
          ('50000000-0000-4000-8000-000000000008', 'SUP-CEB-08', 'Metro Cebu Sanitary Fittings & Packaging', 'quotes@metrocebufittings.sai.local', 'NET_30', TRUE, TRUE)
        ON CONFLICT DO NOTHING
    """))
    connection.execute(text("""
        INSERT INTO supplier_materials (supplier_id, material_id)
        SELECT s.supplier_id, c.material_id
        FROM suppliers s CROSS JOIN catalog_items c
        WHERE (s.supplier_code IN ('SUP-CEB-01', 'SUP-CEB-02', 'SUP-CEB-04', 'SUP-CEB-05')
               AND c.item_code IN ('MAT-FOOD-001', 'MAT-CHEM-002'))
           OR (s.supplier_code IN ('SUP-CEB-03', 'SUP-CEB-06', 'SUP-CEB-07', 'SUP-CEB-08')
               AND c.item_code IN ('MAT-PKG-003', 'MAT-MRO-004'))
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


def ensure_auth_schema():
    from .security import dummy_hash, hash_password, signing_key

    signing_key()
    dummy_hash()
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtext('sia_auth_schema'))"))
        connection.execute(text("""
            ALTER TABLE public.users
                ADD COLUMN IF NOT EXISTS password_hash VARCHAR,
                ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.users(user_id),
                ADD COLUMN IF NOT EXISTS auth_version BIGINT NOT NULL DEFAULT 0
        """))
        # Only the backend can read credentials or write the audit log used for revocation.
        connection.execute(text("ALTER TABLE public.users ENABLE ROW LEVEL SECURITY"))
        connection.execute(text("ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY"))
        connection.execute(text("REVOKE ALL ON public.users, public.audit_events FROM PUBLIC"))
        connection.execute(text("""
            DO $$
            BEGIN
                IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
                    REVOKE ALL ON public.users, public.audit_events FROM anon;
                END IF;
                IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
                    REVOKE ALL ON public.users, public.audit_events FROM authenticated;
                END IF;
            END $$;
        """))
        connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON public.users (lower(email))"))
        # The partial unique index also covers concurrent attempts to insert the first admin.
        connection.execute(text("""
            CREATE UNIQUE INDEX IF NOT EXISTS users_single_admin ON public.users (role) WHERE role = 'ADMIN'
        """))
        connection.execute(text("""
            CREATE OR REPLACE FUNCTION public.prevent_additional_admin_trigger()
            RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            BEGIN
                IF TG_OP = 'DELETE' THEN
                    IF OLD.role = 'ADMIN' THEN
                        RAISE EXCEPTION 'SECURITY_POLICY_VIOLATION: Cannot delete the System Administrator.';
                    END IF;
                    RETURN OLD;
                END IF;
                IF TG_OP = 'INSERT' THEN
                    IF NEW.role = 'ADMIN' AND EXISTS (SELECT 1 FROM public.users WHERE role = 'ADMIN') THEN
                        RAISE EXCEPTION 'SECURITY_POLICY_VIOLATION: Cannot create another System Administrator account.';
                    END IF;
                ELSE
                    IF NEW.role = 'ADMIN' AND OLD.role <> 'ADMIN' THEN
                        RAISE EXCEPTION 'SECURITY_POLICY_VIOLATION: Cannot escalate an existing user to System Administrator.';
                    END IF;
                    IF OLD.role = 'ADMIN' AND (NEW.role IS DISTINCT FROM OLD.role OR NEW.is_active IS NOT TRUE) THEN
                        RAISE EXCEPTION 'SECURITY_POLICY_VIOLATION: Cannot demote or deactivate the System Administrator.';
                    END IF;
                    IF (NEW.password_hash, NEW.role, NEW.is_active, NEW.email, NEW.tenant_id)
                       IS DISTINCT FROM (OLD.password_hash, OLD.role, OLD.is_active, OLD.email, OLD.tenant_id) THEN
                        NEW.auth_version := OLD.auth_version + 1;
                    END IF;
                END IF;
                RETURN NEW;
            END $$;
        """))
        connection.execute(text("DROP TRIGGER IF EXISTS trg_prevent_additional_admin ON public.users"))
        connection.execute(text("""
            CREATE TRIGGER trg_prevent_additional_admin BEFORE INSERT OR UPDATE OR DELETE ON public.users
            FOR EACH ROW EXECUTE FUNCTION public.prevent_additional_admin_trigger()
        """))
        pending = connection.execute(text("""
            SELECT user_id, split_part(lower(email), '@', 1) AS login FROM public.users
            WHERE password_hash IS NULL AND lower(email) LIKE '%@sai.local'
        """)).all()
        default_password = os.getenv("DEV_SEED_PASSWORD", "")
        for user_id, login in pending:
            key = f"DEV_SEED_PASSWORD_{login.upper()}"
            password = os.getenv(key, default_password)
            if len(password.strip()) < 8 or len(password) > 256:
                raise RuntimeError("Configure a valid QA seed password in backend/.env.")
            connection.execute(text("""
                UPDATE public.users SET password_hash = :digest
                WHERE user_id = :id AND password_hash IS NULL
            """), {"digest": hash_password(password), "id": user_id})


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
