"""A recording's session names the message it was sent in [Oracle: R-1017],
and a recording is kept on the server until it is sent (R-1022).

Revision ID: 1b00000000c9
Revises: 1b00000000c8
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "1b00000000c9"
down_revision = "1b00000000c8"
branch_labels = None
depends_on = None

STATE = sa.Enum(
    "recording",
    "stopped",
    "transcribing",
    "transcribed",
    "failed",
    "expired",
    name="recordingstate",
)
DATA = postgresql.JSONB().with_variant(sa.JSON(), "sqlite")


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
    op.create_table(
        "unsent_recordings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column(
            "diagram_id", sa.Integer(), sa.ForeignKey("diagrams.id"), nullable=False
        ),
        sa.Column("state", STATE, nullable=False),
        sa.Column("file_name", sa.String(255), nullable=True),
        sa.Column("audio_path", sa.String(255), nullable=False),
        sa.Column("pieces_held", sa.Integer(), nullable=False),
        sa.Column("bytes", sa.Integer(), nullable=False),
        sa.Column("seconds", sa.Float(), nullable=True),
        sa.Column("transcript_id", sa.String(64), nullable=True),
        sa.Column("utterances", DATA, nullable=True),
        sa.Column("voices", DATA, nullable=True),
        sa.Column("title", sa.String(255), nullable=True),
        sa.Column("recorded_on", sa.Date(), nullable=True),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_unsent_recordings_id", "unsent_recordings", ["id"])
    op.create_index("ix_unsent_recordings_user_id", "unsent_recordings", ["user_id"])
    op.create_index(
        "ix_unsent_recordings_diagram_id", "unsent_recordings", ["diagram_id"]
    )


def downgrade():
    op.drop_table("unsent_recordings")
    STATE.drop(op.get_bind(), checkfirst=True)
    with op.batch_alter_table("discussions") as discussions:
        discussions.drop_column("sent_in_statement_id")
