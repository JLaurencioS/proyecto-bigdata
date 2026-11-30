#!/usr/bin/env python3
"""
clima_por_hora.py - Clima medio por hora del día (hora local de NY) desde el Parquet.
Se usa como clima POR DEFECTO al pedir predicciones al ml-service (limitación declarada:
no es el pronóstico real; más adelante se puede reemplazar por Open-Meteo).

Uso (desde fleet-app/data):
  python clima_por_hora.py trips_sample_joined.parquet          # escribe clima_por_hora.json
Dependencias: pandas pyarrow
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

COLS = {  # columna del parquet -> clave del contrato /predict
    "temperature_2m": "temp_c",
    "precipitation": "precip_mm",
    "wind_speed_10m": "wind_kmh",
    "relative_humidity_2m": "humidity_pct",
}


def main(parquet, out):
    df = pd.read_parquet(parquet, columns=["tpep_pickup_datetime", *COLS])
    hora = df["tpep_pickup_datetime"].dt.hour  # naive = hora local de NY
    medias = df.groupby(hora)[list(COLS)].mean().round(2)
    if len(medias) != 24 or medias.isna().any().any():
        sys.exit("El parquet no cubre las 24 horas con clima completo")
    por_hora = {str(h): {COLS[c]: float(r[c]) for c in COLS} for h, r in medias.iterrows()}
    Path(out).write_text(json.dumps({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": Path(parquet).name,
        "note": "Media por hora local de NY; valor por defecto, no es pronóstico.",
        "by_hour": por_hora,
    }, indent=1), encoding="utf-8")
    print(f"OK -> {out} ({len(por_hora)} horas)")


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else "trips_sample_joined.parquet"
    main(src, Path(__file__).with_name("clima_por_hora.json"))
