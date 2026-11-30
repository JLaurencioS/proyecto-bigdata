import datetime as _dt
import os
from contextlib import asynccontextmanager
from pathlib import Path

import xgboost as xgb
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from features import CLIMA_DEFAULT, Metadata, construir_features

MODEL_DIR = Path(os.getenv("MODEL_DIR", "models/duracion/v1"))
MODEL_VERSION = os.getenv("MODEL_VERSION", "v1")
MIN_DURACION = 1.0  # minutos; evita predicciones <= 0

state = {}


@asynccontextmanager
async def lifespan(_app):
    modelo_path = MODEL_DIR / "xgb_duracion.json"
    meta_path = MODEL_DIR / "xgb_metadata.json"
    for p in (modelo_path, meta_path):
        if not p.exists():
            raise FileNotFoundError(f"Falta {p}. Revisa MODEL_DIR (actual: {MODEL_DIR.resolve()})")
    modelo = xgb.XGBRegressor()
    modelo.load_model(str(modelo_path))
    state["model"] = modelo
    state["meta"] = Metadata(meta_path)
    yield
    state.clear()


app = FastAPI(title="ml-service", version="1.0.0", lifespan=lifespan)


class PredictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    origin_zone: int
    dest_zone: int
    distance_km: float = Field(gt=0, le=150)
    datetime: _dt.datetime
    temp_c: float = CLIMA_DEFAULT["temp_c"]
    precip_mm: float = Field(CLIMA_DEFAULT["precip_mm"], ge=0)
    wind_kmh: float = Field(CLIMA_DEFAULT["wind_kmh"], ge=0)
    humidity_pct: float = Field(CLIMA_DEFAULT["humidity_pct"], ge=0, le=100)


class BatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[PredictRequest] = Field(min_length=1, max_length=48)


class ErrorApi(Exception):
    def __init__(self, status, code, message, details=None):
        self.status, self.code, self.message, self.details = status, code, message, details


def _error(status, code, message, details=None):
    body = {"error": {"code": code, "message": message}}
    if details:
        body["error"]["details"] = details
    return JSONResponse(status_code=status, content=body)


@app.exception_handler(ErrorApi)
async def _h_api(_req: Request, exc: ErrorApi):
    return _error(exc.status, exc.code, exc.message, exc.details)


@app.exception_handler(RequestValidationError)
async def _h_validation(_req: Request, exc: RequestValidationError):
    details = [{"field": ".".join(str(x) for x in e["loc"][1:]), "message": e["msg"]}
               for e in exc.errors()]
    return _error(422, "VALIDATION_ERROR", "Datos inválidos", details)


def _validar_zonas(items, prefijo=""):
    invalidas = []
    for i, it in enumerate(items):
        for campo in ("origin_zone", "dest_zone"):
            valor = getattr(it, campo)
            if valor not in state["meta"].zonas_set:
                nombre = f"items.{i}.{campo}" if prefijo else campo
                invalidas.append({"field": nombre, "value": valor})
    if invalidas:
        msg = (f"La zona {invalidas[0]['value']} no está soportada por el modelo"
               if len(invalidas) == 1 else f"Hay {len(invalidas)} zonas no soportadas por el modelo")
        raise ErrorApi(422, "ZONE_NOT_SUPPORTED", msg, invalidas)


def _predecir(items):
    X = construir_features([it.model_dump() for it in items], state["meta"])
    y = state["model"].predict(X)
    return [round(max(float(v), MIN_DURACION), 2) for v in y]


@app.get("/health")
def health():
    return {"status": "ok", "model_version": MODEL_VERSION}


@app.post("/predict")
def predict(req: PredictRequest):
    _validar_zonas([req])
    return {"duration_min": _predecir([req])[0], "model_version": MODEL_VERSION}


@app.post("/predict/batch")
def predict_batch(req: BatchRequest):
    _validar_zonas(req.items, prefijo="items")
    return {"predictions": _predecir(req.items), "model_version": MODEL_VERSION}
