"""The open vote's text on the choices: each review item keeps the text one
model call writes when the vote opens, and that call is its own purpose in the
model-calls ledger [Oracle: R-0993, R-0994].

Revision ID: 1b00000000c8
Revises: 1b00000000c7
"""

import sqlalchemy as sa
from alembic import op

revision = "1b00000000c8"
down_revision = "1b00000000c7"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "review_items", sa.Column("choices_description", sa.Text(), nullable=True)
    )
    if op.get_bind().dialect.name == "postgresql":
        with op.get_context().autocommit_block():
            op.execute("ALTER TYPE purpose ADD VALUE IF NOT EXISTS 'choices'")


def downgrade():
    op.drop_column("review_items", "choices_description")
    # Postgres cannot drop an enum label; 'choices' stays, unused.
