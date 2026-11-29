#!/usr/bin/env python3
"""
loader.py - Calcula metricas_zona_hora desde el Parquet y las carga en MongoDB.

Uso (WSL):
  python3 loader.py trips_sample_joined.parquet --dry-run
  python3 loader.py trips_sample_joined.parquet --export metricas.json
  python3 loader.py trips_sample_joined.parquet            # carga a Mongo (usa MONGO_URI / MONGO_DB)

Dependencias: pandas pyarrow scikit-learn pymongo python-dotenv
"""
import argparse
import json
import os
import sys
from datetime import datetime, timezone

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.metrics import silhouette_score
from sklearn.preprocessing import StandardScaler

MILLA_A_KM = 1.609344
UMBRAL_LENTO_KMH = 15.0
K_CLUSTERS = 3
ETIQUETAS = ["baja", "media", "alta"]  # de la zona mas rapida a la mas lenta
COLECCION = "metricas_zona_hora"


def limpiar(path):
    cols = ["tpep_pickup_datetime", "tpep_dropoff_datetime",
            "trip_distance", "PULocationID", "fare_amount"]
    df = pd.read_parquet(path, columns=cols)

    pick = df["tpep_pickup_datetime"]
    dur = (df["tpep_dropoff_datetime"] - pick).dt.total_seconds() / 60  # minutos
    km = df["trip_distance"] * MILLA_A_KM
    vel = km / (dur / 60)                                               # km/h
    mes = pick.dt.to_period("M")
    mes_ref = mes.mode()[0]
    zona = df["PULocationID"]

    # Cada regla marca las filas MALAS (los NaN/inf tambien quedan marcados)
    reglas = {
        "duracion fuera de 1-180 min": ~dur.between(1, 180),
        "distancia fuera de 0.3-150 km": ~km.between(0.3, 150),
        "velocidad fuera de 1-100 km/h": ~vel.between(1, 100),
        "tarifa <= 0": ~(df["fare_amount"] > 0),
        "zona de origen invalida (fuera de 1-263)": ~zona.between(1, 263),
        f"recogida fuera del mes {mes_ref}": mes != mes_ref,
    }
    malo = pd.concat(reglas.values(), axis=1).any(axis=1)

    print(f"Filas leidas: {len(df):,}")
    for nombre, mask in reglas.items():
        print(f"  - {nombre}: {int(mask.sum()):,}")
    print(f"Descartadas (cualquier regla): {int(malo.sum()):,} | "
          f"conservadas: {int((~malo).sum()):,}")

    ok = ~malo
    return pd.DataFrame({
        "zone_id": zona[ok].astype(int),
        "hora": pick[ok].dt.hour,
        "dur": dur[ok],
        "km": km[ok],
        "horas": dur[ok] / 60,
        "lento": vel[ok] < UMBRAL_LENTO_KMH,
    })


def agregar(d):
    met = (d.groupby(["zone_id", "hora"])
             .agg(trips=("dur", "size"),
                  avg_duration_min=("dur", "mean"),
                  km=("km", "sum"),
                  horas=("horas", "sum"),
                  slow_pct=("lento", "mean"))
             .reset_index())
    met["avg_speed_kmh"] = met["km"] / met["horas"]
    met["slow_pct"] = met["slow_pct"] * 100  # porcentaje 0-100
    return met


def asignar_cluster(met, min_trips_zona):
    """K-Means por zona. Devuelve {zone_id: 'baja'|'media'|'alta'}."""
    z = met.groupby("zone_id").agg(trips=("trips", "sum"),
                                   km=("km", "sum"),
                                   horas=("horas", "sum"))
    z["avg_speed_kmh"] = z["km"] / z["horas"]
    z["slow_pct"] = (met.assign(p=met["slow_pct"] * met["trips"])
                        .groupby("zone_id")["p"].sum() / z["trips"])
    z["std_vel_horas"] = met.groupby("zone_id")["avg_speed_kmh"].std().fillna(0)
    z = z[z["trips"] >= min_trips_zona]

    if len(z) < K_CLUSTERS:
        print(f"AVISO: solo {len(z)} zonas con >= {min_trips_zona} viajes; "
              "no se calcula clúster (queda null).")
        return {}

    feats = ["avg_speed_kmh", "slow_pct", "std_vel_horas"]
    X = StandardScaler().fit_transform(z[feats])
    km = KMeans(n_clusters=K_CLUSTERS, n_init=10, random_state=42).fit(X)
    z["label"] = km.labels_
    print(f"K-Means k={K_CLUSTERS}: silhouette = {silhouette_score(X, km.labels_):.3f} "
          f"sobre {len(z)} zonas")

    orden = (z.groupby("label")["avg_speed_kmh"].mean()
              .sort_values(ascending=False).index)
    mapa = dict(zip(orden, ETIQUETAS))
    return {int(i): mapa[l] for i, l in z["label"].items()}


def construir_docs(met, clusters, run_ts):
    docs = []
    for r in met.itertuples(index=False):
        docs.append({
            "zone_id": int(r.zone_id),
            "hour": int(r.hora),
            "trips": int(r.trips),
            "avg_duration_min": round(float(r.avg_duration_min), 2),
            "avg_speed_kmh": round(float(r.avg_speed_kmh), 2),
            "slow_pct": round(float(r.slow_pct), 2),
            "cluster": clusters.get(int(r.zone_id)),  # None -> null
            "updated_at": run_ts,
        })
    return docs


def resumen(docs):
    print(f"\nDocumentos: {len(docs):,} | zonas: {len({d['zone_id'] for d in docs})} "
          f"| viajes: {sum(d['trips'] for d in docs):,}")
    por_zona = {d["zone_id"]: d["cluster"] for d in docs}
    print("Zonas por clúster:", pd.Series(list(por_zona.values())).fillna("null")
          .value_counts().to_dict())
    print("Ejemplo:", {k: v for k, v in docs[0].items() if k != "updated_at"})


def exportar(docs, ruta):
    salida = [{**d, "updated_at": {"$date": d["updated_at"].isoformat().replace("+00:00", "Z")}}
              for d in docs]
    with open(ruta, "w", encoding="utf-8") as f:
        json.dump(salida, f)
    print(f"Exportado: {ruta}")
    print("Importar desde Windows:\n"
          f"  mongoimport --uri mongodb://127.0.0.1:27017 --db fleet --collection {COLECCION} "
          f"--jsonArray --file {os.path.basename(ruta)} --mode upsert --upsertFields zone_id,hour\n"
          f"  (antes, en mongosh: db.{COLECCION}.deleteMany({{ _test: true }}))")


def cargar_mongo(docs, run_ts):
    from pymongo import MongoClient, UpdateOne
    try:
        from dotenv import load_dotenv
        load_dotenv()
    except ImportError:
        pass
    uri = os.environ.get("MONGO_URI", "mongodb://127.0.0.1:27017")
    db = os.environ.get("MONGO_DB", "fleet")

    client = MongoClient(uri, serverSelectionTimeoutMS=5000)
    col = client[db][COLECCION]
    col.create_index([("zone_id", 1), ("hour", 1)])

    ops = [UpdateOne({"zone_id": d["zone_id"], "hour": d["hour"]},
                     {"$set": d, "$unset": {"_test": ""}}, upsert=True) for d in docs]
    for i in range(0, len(ops), 1000):
        col.bulk_write(ops[i:i + 1000], ordered=False)

    # Snapshot completo: elimina lo que no se actualizo en esta corrida (incluye _test)
    borrados = col.delete_many({"updated_at": {"$lt": run_ts}}).deleted_count
    print(f"Upsert: {len(ops):,} documentos en {db}.{COLECCION} | obsoletos borrados: {borrados}")
    client.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("parquet")
    ap.add_argument("--min-trips-zona", type=int, default=100,
                    help="minimo de viajes por zona para asignarle clúster")
    ap.add_argument("--dry-run", action="store_true", help="solo imprime el resumen")
    ap.add_argument("--export", metavar="RUTA.json", help="escribe JSON para mongoimport")
    args = ap.parse_args()

    # Mongo guarda milisegundos: se trunca para que la comparacion $lt sea exacta
    run_ts = datetime.now(timezone.utc)
    run_ts = run_ts.replace(microsecond=(run_ts.microsecond // 1000) * 1000)

    d = limpiar(args.parquet)
    met = agregar(d)
    clusters = asignar_cluster(met, args.min_trips_zona)
    docs = construir_docs(met, clusters, run_ts)
    resumen(docs)

    if args.dry_run:
        return
    if args.export:
        exportar(docs, args.export)
        return
    cargar_mongo(docs, run_ts)


if __name__ == "__main__":
    sys.exit(main())