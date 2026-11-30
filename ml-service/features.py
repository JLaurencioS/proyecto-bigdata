"""Construcción de variables. Es la ÚNICA fuente de verdad: lo
usan train.py y ml-service."""
import json
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

NY = ZoneInfo("America/New_York")
MILLA_A_KM = 1.609344

# Valores neutros cuando la petición no trae clima
CLIMA_DEFAULT = {"temp_c": 10.0, "precip_mm": 0.0, "wind_kmh": 10.0, "humidity_pct": 60.0}


class Metadata:
    def __init__(self, path):
        meta = json.loads(Path(path).read_text(encoding="utf-8"))
        self.features = meta["features"]                      # orden de columnas
        self.zonas = np.array(meta["zonas"], dtype="int32")   # categorías del modelo
        self.zonas_set = set(meta["zonas"])


def a_hora_ny(dt):
    """Sin zona horaria = hora local de NY; con zona, se convierte a NY."""
    return dt.replace(tzinfo=NY) if dt.tzinfo is None else dt.astimezone(NY)


def construir_features(items, meta):
    """items: lista de dicts con las claves del contrato /predict.
    Devuelve el DataFrame del modelo."""
    filas = []
    for it in items:
        t = a_hora_ny(it["datetime"])
        dow = t.weekday()  # 0 = lunes ... 6 = domingo
        filas.append({
            "PULocationID": it["origin_zone"],
            "DOLocationID": it["dest_zone"],
            "trip_distance": it["distance_km"] / MILLA_A_KM,  # el modelo usa millas
            "hora": t.hour,
            "dia_semana": dow,
            "fin_de_semana": int(dow >= 5),
            "precipitation": it.get("precip_mm", CLIMA_DEFAULT["precip_mm"]),
            "temperature_2m": it.get("temp_c", CLIMA_DEFAULT["temp_c"]),
            "wind_speed_10m": it.get("wind_kmh", CLIMA_DEFAULT["wind_kmh"]),
            "relative_humidity_2m": it.get("humidity_pct", CLIMA_DEFAULT["humidity_pct"]),
        })
    X = pd.DataFrame(filas)[meta.features]
    for c in ("PULocationID", "DOLocationID"):
        X[c] = pd.Categorical(X[c].astype("int32"), categories=meta.zonas)
    return X
