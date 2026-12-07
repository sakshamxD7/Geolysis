"""SQLAlchemy 2 + GeoAlchemy2 database layer (PostGIS primary, local SQLite fallback)."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    create_engine,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.types import JSON

try:
    from geoalchemy2 import Geometry
except ImportError:  # pragma: no cover
    Geometry = None  # type: ignore

DEFAULT_SQLITE_PATH = Path(__file__).resolve().parents[1] / "geolysis_local.db"
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{DEFAULT_SQLITE_PATH.as_posix()}")
IS_POSTGRES = DATABASE_URL.startswith("postgresql")


class Base(DeclarativeBase):
    pass


def _geom_col():
    if IS_POSTGRES and Geometry is not None:
        return Column(Geometry(geometry_type="POLYGON", srid=4326), nullable=False)
    return Column(Text, nullable=False)


class ParcelModel(Base):
    __tablename__ = "parcels"

    parcel_id = Column(String(32), primary_key=True)
    ulpin_ready_id = Column(String(64), nullable=False)
    block = Column(String(16), nullable=False)
    owner = Column(String(128), nullable=False)
    geometry = _geom_col() if IS_POSTGRES and Geometry is not None else Column(Text, nullable=False)
    geometry_geojson = Column(JSON, nullable=False)
    area_m2 = Column(Float, nullable=False)
    perimeter_m = Column(Float, nullable=False)
    confidence_score = Column(Float, nullable=False)
    status = Column(String(16), nullable=False)  # Green / Yellow / Red
    status_code = Column(String(2), nullable=False)  # G / Y / R
    primary_issue = Column(String(128), nullable=True)
    recommended_action = Column(Text, nullable=False)
    sources = Column(JSON, nullable=False)
    metrics = Column(JSON, nullable=False)
    parts = Column(JSON, nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class SourceRecordModel(Base):
    __tablename__ = "source_records"

    id = Column(Integer, primary_key=True, autoincrement=True)
    parcel_id = Column(String(32), ForeignKey("parcels.parcel_id", ondelete="CASCADE"), nullable=False, index=True)
    source_type = Column(String(24), nullable=False)  # cadastral / drone / gnss / municipal
    raw_geometry_geojson = Column(JSON, nullable=True)
    raw_area_m2 = Column(Float, nullable=True)
    raw_attributes = Column(JSON, nullable=False)
    ingested_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class ConflictLogModel(Base):
    __tablename__ = "conflict_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    conflict_key = Column(String(96), nullable=False, index=True)
    parcel_id = Column(String(32), ForeignKey("parcels.parcel_id", ondelete="CASCADE"), nullable=False, index=True)
    conflict_type = Column(String(32), nullable=False)  # overlap / boundary_deviation / attribute_mismatch / source_gap
    kind = Column(String(24), nullable=False)
    label = Column(String(64), nullable=False)
    severity = Column(String(16), nullable=False)
    details = Column(JSON, nullable=False)
    detected_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    resolved = Column(Boolean, default=False, nullable=False)
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    resolved_by = Column(String(128), nullable=True)


class ParcelHistoryModel(Base):
    __tablename__ = "parcel_history"

    id = Column(Integer, primary_key=True, autoincrement=True)
    parcel_id = Column(String(32), ForeignKey("parcels.parcel_id", ondelete="CASCADE"), nullable=False, index=True)
    confidence_score = Column(Float, nullable=False)
    status = Column(String(16), nullable=False)
    status_code = Column(String(2), nullable=False)
    primary_issue = Column(String(128), nullable=True)
    trigger = Column(String(128), nullable=False)
    recorded_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class AuditLogModel(Base):
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    recorded_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    actor = Column(String(64), nullable=False)
    parcel_id = Column(String(32), nullable=True)
    from_status = Column(String(16), nullable=True)
    to_status = Column(String(16), nullable=True)
    summary = Column(Text, nullable=True)
    trigger = Column(String(160), nullable=False)


connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args, future=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, class_=Session)


def init_db() -> None:
    if IS_POSTGRES:
        with engine.begin() as conn:
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis"))
    Base.metadata.create_all(bind=engine)
