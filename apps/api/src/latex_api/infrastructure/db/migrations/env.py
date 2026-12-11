"""Alembic environment. Migrations are always run through ``latex_api.infrastructure.db.migrate``
which passes an open connection (PRAGMAs applied, transaction begun)."""

from __future__ import annotations

from alembic import context

connection = context.config.attributes.get("connection")
if connection is None:  # pragma: no cover - guard against running the alembic CLI directly
    raise RuntimeError("Run migrations with `latexws-api migrate`")

context.configure(
    connection=connection,
    target_metadata=None,
    render_as_batch=True,
    transactional_ddl=True,
)
with context.begin_transaction():
    context.run_migrations()
