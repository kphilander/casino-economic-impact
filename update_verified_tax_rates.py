#!/usr/bin/env python3
"""Refresh the legacy export from the canonical schedule without changing rates."""
import json
from pathlib import Path

root = Path(__file__).resolve().parent
source = root / "webapp/src/data/gamingTaxRates.json"
payload = source.read_bytes()
if len(json.loads(payload)["rates"]) != 50:
    raise ValueError("Expected 50 state schedules")
(root / "gaming_tax_rates_frontend.json").write_bytes(payload)
