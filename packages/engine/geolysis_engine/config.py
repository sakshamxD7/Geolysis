"""Runtime configuration loader and schema for the Geolysis engine."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any
import yaml


DEFAULT_CONFIG_PATH = Path(__file__).resolve().parent / "config.yaml"


@dataclass
class RegionConfig:
    name: str = "Sample village block, Jaipur district"
    crs_storage: str = "EPSG:4326"
    crs_metric: str = "EPSG:32643"
    origin_lat: float = 26.9117
    origin_lon: float = 75.7440
    width_m: float = 960.0
    height_m: float = 620.0


@dataclass
class WeightsConfig:
    w1: float = 0.50
    w2: float = 0.30
    w3: float = 0.20

    def normalized(self) -> tuple[float, float, float]:
        total = self.w1 + self.w2 + self.w3
        if total <= 0:
            return (0.50, 0.30, 0.20)
        return (self.w1 / total, self.w2 / total, self.w3 / total)


@dataclass
class ThresholdsConfig:
    green: float = 0.85
    red: float = 0.50
    iou_match_min: float = 0.30
    overlap_tol_m2: float = 3.0
    deviation_minor_m: float = 2.0
    deviation_major_m: float = 5.0
    area_minor_pct: float = 5.0
    area_major_pct: float = 15.0
    owner_sim_min: float = 0.50
    densify_step_m: float = 3.0


@dataclass
class PenaltiesConfig:
    overlap: float = 0.30
    dev_major: float = 0.25
    dev_minor: float = 0.12
    area_major: float = 0.22
    area_minor: float = 0.08
    id_mismatch: float = 0.12
    owner_mismatch: float = 0.08
    missing_municipal: float = 0.08
    no_drone: float = 0.06


@dataclass
class EngineConfig:
    region: RegionConfig = field(default_factory=RegionConfig)
    weights: WeightsConfig = field(default_factory=WeightsConfig)
    thresholds: ThresholdsConfig = field(default_factory=ThresholdsConfig)
    penalties: PenaltiesConfig = field(default_factory=PenaltiesConfig)

    @classmethod
    def from_yaml(cls, path: Path | str | None = None) -> "EngineConfig":
        target = Path(path) if path else DEFAULT_CONFIG_PATH
        with target.open("r", encoding="utf-8") as fh:
            raw = yaml.safe_load(fh) or {}
        return cls.from_dict(raw)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "EngineConfig":
        return cls(
            region=RegionConfig(**(data.get("region") or {})),
            weights=WeightsConfig(**(data.get("weights") or {})),
            thresholds=ThresholdsConfig(**(data.get("thresholds") or {})),
            penalties=PenaltiesConfig(**(data.get("penalties") or {})),
        )

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def with_overrides(self, flat: dict[str, Any]) -> "EngineConfig":
        """Apply flat UI/API overrides (w1, w2, w3, green, red, dev, area_min, etc.)."""
        d = self.to_dict()
        mapping = {
            "w1": ("weights", "w1"),
            "w2": ("weights", "w2"),
            "w3": ("weights", "w3"),
            "green": ("thresholds", "green"),
            "red": ("thresholds", "red"),
            "deviation_minor_m": ("thresholds", "deviation_minor_m"),
            "dev": ("thresholds", "deviation_minor_m"),
            "deviation_major_m": ("thresholds", "deviation_major_m"),
            "area_minor_pct": ("thresholds", "area_minor_pct"),
            "area_min": ("thresholds", "area_minor_pct"),
            "area_major_pct": ("thresholds", "area_major_pct"),
            "overlap_tol_m2": ("thresholds", "overlap_tol_m2"),
        }
        for key, value in flat.items():
            if value is None:
                continue
            if key in mapping:
                sect, field_name = mapping[key]
                d[sect][field_name] = float(value)
            elif key in ("weights", "thresholds", "penalties", "region") and isinstance(value, dict):
                d[key].update(value)
        return EngineConfig.from_dict(d)
