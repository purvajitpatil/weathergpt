"""The curve that turns the provider's own forecast into a probability. Training and the service share it."""
from __future__ import annotations

import numpy as np


def start_terms(x: np.ndarray, name: str, unit: str, amount_column: int) -> np.ndarray:
    """x holds the window features in their full order, for heavy rain followed by the limit in mm."""
    from features40 import WINDOW_FEATURES

    amount = np.log1p(np.clip(x[:, amount_column] * (3.6 if unit == "km/h" else 1), 0, None))
    cols = [amount, amount ** 2, x[:, WINDOW_FEATURES.index("lead_h")] / 24]
    return np.column_stack(cols + ([x[:, len(WINDOW_FEATURES)] > 60] if name == "heavy-rain" else []))
