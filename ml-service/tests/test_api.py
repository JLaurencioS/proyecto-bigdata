import pandas as pd
import pytest
import xgboost as xgb
from fastapi.testclient import TestClient

from app import MODEL_DIR, app
from features import Metadata

BASE = {"origin_zone": 132, "dest_zone": 233, "distance_km": 17.1 * 1.609344,
        "datetime": "2024-01-20T13:00:00",  # sábado, hora local NY
        "temp_c": -3.4, "precip_mm": 0.0, "wind_kmh": 25.1, "humidity_pct": 37.0}


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:  # el "with" ejecuta el lifespan (carga el modelo)
        yield c


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_predict_ok(client):
    r = client.post("/predict", json=BASE)
    assert r.status_code == 200
    assert r.json()["duration_min"] > 1


def test_paridad_con_predecir_ejemplo(client):
    """El servicio debe dar lo mismo que predecir_ejemplo.py (evita training/serving skew)."""
    modelo = xgb.XGBRegressor()
    modelo.load_model(str(MODEL_DIR / "xgb_duracion.json"))
    meta = Metadata(MODEL_DIR / "xgb_metadata.json")
    viaje = pd.DataFrame([{
        "PULocationID": 132, "DOLocationID": 233, "trip_distance": 17.1,
        "hora": 13, "dia_semana": 5, "fin_de_semana": 1,
        "precipitation": 0.0, "temperature_2m": -3.4,
        "wind_speed_10m": 25.1, "relative_humidity_2m": 37.0,
    }])[meta.features]
    for c in ("PULocationID", "DOLocationID"):
        viaje[c] = pd.Categorical(viaje[c].astype("int32"), categories=meta.zonas)
    esperado = float(modelo.predict(viaje)[0])
    r = client.post("/predict", json=BASE)
    assert r.json()["duration_min"] == pytest.approx(esperado, abs=0.02)


def test_zona_con_zona_horaria_equivale_a_hora_ny(client):
    # 18:00Z = 13:00 en Nueva York (enero, UTC-5)
    a = client.post("/predict", json=BASE).json()["duration_min"]
    b = client.post("/predict", json={**BASE, "datetime": "2024-01-20T18:00:00Z"}).json()["duration_min"]
    assert a == b


def test_zona_no_soportada_422(client):
    r = client.post("/predict", json={**BASE, "origin_zone": 2})
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "ZONE_NOT_SUPPORTED" and err["details"][0]["field"] == "origin_zone"


def test_validacion_422(client):
    r = client.post("/predict", json={**BASE, "distance_km": -5})
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"
    r = client.post("/predict", json={**BASE, "campo_raro": 1})
    assert r.status_code == 422


def test_batch_24_horas(client):
    items = [{**BASE, "datetime": f"2024-01-22T{h:02d}:00:00"} for h in range(24)]
    r = client.post("/predict/batch", json={"items": items})
    assert r.status_code == 200 and len(r.json()["predictions"]) == 24


def test_batch_zona_invalida_indica_posicion(client):
    items = [BASE, {**BASE, "dest_zone": 1}]
    r = client.post("/predict/batch", json={"items": items})
    assert r.status_code == 422
    assert r.json()["error"]["details"][0]["field"] == "items.1.dest_zone"
