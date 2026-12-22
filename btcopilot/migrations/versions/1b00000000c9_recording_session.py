"""A recording's session names the message it was sent in [Oracle: R-1017].

Revision ID: 1b00000000c9
Revises: 1b00000000c8
"""

import sqlalchemy as sa
from alembic import op

revision = "1b00000000c9"
down_revision = "1b00000000c8"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("discussions") as discussions:
        discussions.add_column(
            sa.Column(
                "sent_in_statement_id",
                sa.Integer(),
                sa.ForeignKey(
                    "statements.id", name="fk_discussions_sent_in_statement_id"
                ),
                nullable=True,
            )
        )


def downgrade():
    with op.batch_alter_table("discussions") as discussions:
        discussions.drop_column("sent_in_statement_id")
