from typing import Any, Literal
from uuid import UUID

from fastapi import Query
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.workflow import fail, rows


class PageQuery:
    def __init__(
        self,
        page: int = Query(1, ge=1),
        page_size: int = Query(10, ge=5, le=100),
        search: str | None = Query(None),
        status: str | None = Query(None),
        site_id: UUID | None = Query(None),
        sort_by: str | None = Query(None),
        sort_dir: Literal["asc", "desc"] = Query("desc"),
    ):
        self.page = page
        self.page_size = page_size
        self.search = (search or "").strip()
        self.status = status
        self.site_id = site_id
        self.sort_by = sort_by
        self.sort_dir = sort_dir


class Pagination(BaseModel):
    total_count: int
    total_pages: int
    current_page: int
    page_size: int
    has_next: bool
    has_prev: bool


class WorkspacePage(BaseModel):
    items: list[dict[str, Any]]
    pagination: Pagination


def purchase_line_search(pr_id: str) -> str:
    return f"""EXISTS (
        SELECT 1 FROM pr_lines search_line LEFT JOIN catalog_items search_item USING (material_id)
        WHERE search_line.pr_id = {pr_id}
          AND (search_item.name ILIKE :search ESCAPE '!' OR search_item.item_code ILIKE :search ESCAPE '!'
               OR search_line.spec_description ILIKE :search ESCAPE '!')
    )"""


def order_line_search(po_id: str) -> str:
    return f"""EXISTS (
        SELECT 1 FROM po_lines search_line LEFT JOIN catalog_items search_item USING (material_id)
        WHERE search_line.po_id = {po_id}
          AND (search_line.item_description ILIKE :search ESCAPE '!' OR search_item.item_code ILIKE :search ESCAPE '!'
               OR search_item.name ILIKE :search ESCAPE '!')
    )"""


def search_pattern(value: str) -> str:
    return "%" + value.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"


def paginate_rows(db: Session, page: int, page_size: int, *, columns: str, source: str,
                  where: str, order: str, params: dict[str, Any]) -> WorkspacePage:
    total_count = db.execute(text(f"SELECT COUNT(*) {source} WHERE {where}"), params).scalar_one()
    total_pages = (total_count + page_size - 1) // page_size
    current_page = min(page, max(1, total_pages))
    items = rows(db, f"""
        SELECT {columns} {source} WHERE {where}
        ORDER BY {order}
        LIMIT :page_size OFFSET :offset
    """, **params, page_size=page_size, offset=(current_page - 1) * page_size)
    return WorkspacePage(items=jsonable_encoder(items), pagination=Pagination(
        total_count=total_count, total_pages=total_pages, current_page=current_page,
        page_size=page_size, has_next=current_page < total_pages, has_prev=current_page > 1,
    ))


def paginate(
    db: Session, query: PageQuery, tenant_id: UUID, *,
    columns: str, source: str, status_column: str, search_columns: tuple[str, ...],
    sorts: dict[str, str], default_order: str, key: str, search_relation: str = "",
    legacy_status: str | None = None, scope: str = "TRUE", viewer_id: UUID | None = None,
) -> WorkspacePage:
    # Route-owned SQL expressions are fixed. Request values are bound separately.
    if query.sort_by is not None and query.sort_by not in sorts:
        fail(422, "INVALID_SORT_COLUMN", "Choose a supported sort column.", allowed=list(sorts))
    order = default_order
    if query.sort_by is not None:
        direction = "ASC" if query.sort_dir == "asc" else "DESC"
        order = f"{sorts[query.sort_by]} {direction} NULLS LAST"

    predicates = ["s.tenant_id = :tenant", f"({scope})"]
    params: dict[str, Any] = {"tenant": tenant_id, "viewer": viewer_id}
    if query.site_id is not None:
        predicates.append("s.site_id = :site")
        params["site"] = query.site_id
    status = query.status if query.status is not None else legacy_status
    if status and status != "ALL":
        predicates.append(f"CAST(({status_column}) AS text) = :status")
        params["status"] = status
    if query.search:
        terms = [f"{column} ILIKE :search ESCAPE '!'" for column in search_columns]
        if search_relation:
            terms.append(search_relation)
        predicates.append("(" + " OR ".join(terms) + ")")
        params["search"] = search_pattern(query.search)

    return paginate_rows(db, query.page, query.page_size, columns=columns, source=source,
                         where=" AND ".join(predicates), order=f"{order}, {key}", params=params)
