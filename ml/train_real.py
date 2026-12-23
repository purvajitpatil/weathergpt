"""
WeatherGPT - Real Data Training Pipeline
Trains XGBoost on real historical weather data from Open-Meteo Archive.
"""

import json
import sys
from datetime import datetime
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.metrics import (
    accuracy_score, precision_score, recall_score, f1_score,
    roc_auc_score, average_precision_score, brier_score_loss,
    classification_report, confusion_matrix
)
from sklearn.model_selection import train_test_split

FEATURE_COLS = [
    "temp_celsius", "feels_like_celsius", "humidity_percent",
    "wind_speed_kmh", "pressure_hpa", "cloud_cover_percent",
    "visibility_km", "dew_point_celsius", "uv_index",
    "hour_of_day", "day_of_week", "month",
    "lat", "lon"
]

TARGET_COL = "will_rain"
MODEL_DIR = Path(__file__).parent / "models"
DATA_PATH = Path(__file__).parent / "data" / "real_weather_data.csv"
SYNTHETIC_DATA_PATH = Path(__file__).parent / "data" / "sample_weather.csv"


def load_real_data() -> pd.DataFrame:
    """Load real weather data, fall back to synthetic if not available."""
    if DATA_PATH.exists():
        print(f"Loading real data from {DATA_PATH}")
        df = pd.read_csv(DATA_PATH)
        print(f"  Loaded {len(df)} samples from real weather API")
        return df
    elif SYNTHETIC_DATA_PATH.exists():
        print(f"No real data found. Loading synthetic data from {SYNTHETIC_DATA_PATH}")
        df = pd.read_csv(SYNTHETIC_DATA_PATH)
        return df
    else:
        print("No data found. Please run fetch_data.py first.")
        sys.exit(1)


def prepare_features(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.Series]:
    """Prepare feature matrix and target vector, handling missing values."""
    # Drop rows with missing target
    df = df.dropna(subset=[TARGET_COL])

    # Keep only available feature columns
    available_features = [c for c in FEATURE_COLS if c in df.columns]
    missing_features = set(FEATURE_COLS) - set(available_features)
    if missing_features:
        print(f"  Warning: Missing features: {missing_features}")

    X = df[available_features].copy()
    y = df[TARGET_COL].astype(int)

    # Fill missing values with median (for numeric features)
    for col in X.columns:
        if X[col].isna().any():
            median_val = X[col].median()
            X[col] = X[col].fillna(median_val)
            print(f"  Filled {X[col].isna().sum()} missing values in '{col}' with median ({median_val:.2f})")

    return X, y


def train_xgboost(X_train, y_train, X_val, y_val) -> tuple:
    """Train XGBoost with hyperparameter tuning."""
    import xgboost as xgb

    # Calculate class weight for imbalanced data
    n_pos = y_train.sum()
    n_neg = len(y_train) - n_pos
    scale_pos_weight = n_neg / n_pos if n_pos > 0 else 1.0
    print(f"  Class balance: {n_pos} positive, {n_neg} negative")
    print(f"  Scale pos weight: {scale_pos_weight:.2f}")

    model = xgb.XGBClassifier(
        n_estimators=300,
        max_depth=7,
        learning_rate=0.05,
        subsample=0.8,
        colsample_bytree=0.8,
        min_child_weight=5,
        gamma=0.1,
        reg_alpha=0.1,
        reg_lambda=1.0,
        scale_pos_weight=scale_pos_weight,
        eval_metric="logloss",
        random_state=42,
        early_stopping_rounds=20,
    )

    model.fit(
        X_train, y_train,
        eval_set=[(X_val, y_val)],
        verbose=False,
    )

    return model


def evaluate_model(model, X_test, y_test) -> dict:
    """Comprehensive model evaluation."""
    y_pred = model.predict(X_test)
    y_prob = model.predict_proba(X_test)[:, 1]

    metrics = {
        "accuracy": round(accuracy_score(y_test, y_pred), 4),
        "precision": round(precision_score(y_test, y_pred, zero_division=0), 4),
        "recall": round(recall_score(y_test, y_pred, zero_division=0), 4),
        "f1": round(f1_score(y_test, y_pred, zero_division=0), 4),
        "roc_auc": round(roc_auc_score(y_test, y_prob), 4),
        "pr_auc": round(average_precision_score(y_test, y_prob), 4),
        "brier_score": round(brier_score_loss(y_test, y_prob), 4),
        "test_samples": int(len(X_test)),
        "positive_rate_test": round(float(y_test.mean()), 4),
        "best_iteration": int(model.best_iteration) if hasattr(model, "best_iteration") else None,
    }

    print("\n" + "=" * 50)
    print("Model Evaluation")
    print("=" * 50)
    for k, v in metrics.items():
        print(f"  {k}: {v}")

    print("\nClassification Report:")
    print(classification_report(y_test, y_pred, target_names=["No Rain", "Rain"]))

    print("Confusion Matrix:")
    cm = confusion_matrix(y_test, y_pred)
    print(f"  TN: {cm[0][0]:>6}  FP: {cm[0][1]:>6}")
    print(f"  FN: {cm[1][0]:>6}  TP: {cm[1][1]:>6}")

    return metrics


def get_feature_importance(model, feature_names: list) -> list:
    """Get top feature importances."""
    importances = model.feature_importances_
    indices = np.argsort(importances)[::-1]
    return [
        {"feature": feature_names[i], "importance": round(float(importances[i]), 4)}
        for i in indices[:10]
    ]


def save_model(model, metrics: dict, feature_importance: list, training_data_source: str):
    """Save model and metadata."""
    MODEL_DIR.mkdir(parents=True, exist_ok=True)

    model_path = MODEL_DIR / "rain_risk_model.pkl"
    joblib.dump(model, model_path)
    print(f"\nModel saved to {model_path}")

    # Determine model version
    data_quality = "real" if "real" in training_data_source else "synthetic"
    model_version = f"xgb-rain-real-{datetime.now().strftime('%Y%m%d')}" if data_quality == "real" else "xgb-rain-v1.2"

    meta = {
        "model_version": model_version,
        "trained_at": datetime.utcnow().isoformat() + "Z",
        "features": FEATURE_COLS,
        "metrics": metrics,
        "feature_importance": feature_importance,
        "algorithm": "XGBClassifier",
        "training_data_source": training_data_source,
        "is_real_data": data_quality == "real",
    }

    meta_path = MODEL_DIR / "model_meta.json"
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print(f"Metadata saved to {meta_path}")
    print(f"Model version: {model_version}")


def main():
    print("=" * 60)
    print("WeatherGPT Rain Risk Classifier - Real Data Training")
    print("=" * 60)

    # Load data
    df = load_real_data()
    print(f"Dataset: {len(df)} samples, {df[TARGET_COL].mean():.1%} positive rate")

    # Prepare features
    X, y = prepare_features(df)
    print(f"Feature matrix: {X.shape[0]} samples, {X.shape[1]} features")
    print(f"Target distribution: {y.value_counts().to_dict()}")

    # Time-based train/val/test split (80/10/10)
    n = len(X)
    train_end = int(n * 0.8)
    val_end = int(n * 0.9)

    X_train, y_train = X.iloc[:train_end], y.iloc[:train_end]
    X_val, y_val = X.iloc[train_end:val_end], y.iloc[train_end:val_end]
    X_test, y_test = X.iloc[val_end:], y.iloc[val_end:]

    print(f"\nSplit: train={len(X_train)}, val={len(X_val)}, test={len(X_test)}")

    # Train
    print("\nTraining XGBoost model...")
    model = train_xgboost(X_train, y_train, X_val, y_val)

    # Evaluate
    metrics = evaluate_model(model, X_test, y_test)

    # Feature importance
    print("\nTop 10 Feature Importances:")
    feature_importance = get_feature_importance(model, X.columns.tolist())
    for f in feature_importance:
        print(f"  {f['feature']:25s} {f['importance']:.4f}")

    # Save
    training_source = "real (Open-Meteo Archive API, Indian cities)" if DATA_PATH.exists() else "synthetic"
    save_model(model, metrics, feature_importance, training_source)

    print("\n" + "=" * 60)
    print("Training complete!")
    print("=" * 60)


if __name__ == "__main__":
    main()
