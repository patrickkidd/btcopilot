import datetime
import enum

from sqlalchemy import (
    JSON,
    Column,
    Date,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    Integer,
    String,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship, validates

from btcopilot.extensions import db
from btcopilot.modelmixin import ModelMixin

KEPT = datetime.timedelta(days=30)


class RecordingState(enum.StrEnum):
    Recording = "recording"
    Stopped = "stopped"
    Transcribing = "transcribing"
    Transcribed = "transcribed"
    Failed = "failed"
    Expired = "expired"


class UnsentRecording(db.Model, ModelMixin):
    """A recording kept on the server from its first second until it is sent,
    so no crash of the page, the phone or the server loses it; the row and
    its audio go at the send (R-1022)."""

    __tablename__ = "unsent_recordings"

    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    diagram_id = Column(Integer, ForeignKey("diagrams.id"), nullable=False, index=True)
    state = Column(
        Enum(RecordingState, values_callable=lambda e: [x.value for x in e]),
        nullable=False,
        default=RecordingState.Recording,
    )
    file_name = Column(String(255))
    audio_path = Column(String(255), nullable=False)
    pieces_held = Column(Integer, nullable=False, default=0)
    bytes = Column(Integer, nullable=False, default=0)
    seconds = Column(Float)
    transcript_id = Column(String(64))
    utterances = Column(JSONB().with_variant(JSON(), "sqlite"))
    voices = Column(JSONB().with_variant(JSON(), "sqlite"))
    title = Column(String(255))
    recorded_on = Column(Date)
    expires_at = Column(DateTime, nullable=False)

    diagram = relationship("Diagram")

    @validates("title", "file_name")
    def _fits(self, key, words):
        """Postgres refuses more than the column holds; SQLite does not."""
        most = self.__table__.c[key].type.length
        if words and len(words) > most:
            said = key.replace("_", " ")
            raise ValueError(f"A recording's {said} is at most {most} characters")
        return words

    @classmethod
    def locked(cls, row_id: int) -> "UnsentRecording | None":
        """The row as it stands now, held until the commit so two writers take
        turns."""
        return (
            cls.query.filter_by(id=row_id)
            .with_for_update()
            .populate_existing()
            .first()
        )

    def __repr__(self):
        return f"<UnsentRecording {self.id}: {self.state} {self.bytes} bytes>"
