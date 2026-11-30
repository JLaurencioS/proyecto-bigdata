# ml-service

Servicio FastAPI que expone el modelo XGBoost de duración de viaje.
Vive fuera de `fleet-app`. Contrato: `openapi-ml.yml` (separado del `openapi.yml` de la app).

## Modelo (requerido)
Copia aquí los dos archivos que entrega el equipo de modelado:
```
models/duracion/v1/xgb_duracion.json
models/duracion/v1/xgb_metadata.json
```
Se guardó con XGBoost 3.4.1: usa esa versión o una más nueva.
Otra ruta/versión: variables `MODEL_DIR` y `MODEL_VERSION`.

## Ejecutar (PowerShell o WSL, dentro de `ml-service/`)
```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1      # en WSL: source .venv/bin/activate
pip install -r requirements.txt
python -m pytest tests -v       # deben pasar los 8
uvicorn app:app --host 127.0.0.1 --port 8001
```
Docs interactivas: http://127.0.0.1:8001/docs

```powershell
curl.exe -s http://127.0.0.1:8001/health
curl.exe -s -X POST http://127.0.0.1:8001/predict -H "Content-Type: application/json" -d '{\"origin_zone\":132,\"dest_zone\":233,\"distance_km\":27.5,\"datetime\":\"2024-01-20T13:00:00\"}'
```

## Notas
- `features.py` es la única fuente de verdad de las variables (también para `train.py`).
- Sin clima en la petición se usan valores neutros (`CLIMA_DEFAULT`).
- `datetime` sin zona = hora de Nueva York; con zona se convierte.
- `test_paridad_con_predecir_ejemplo` compara el servicio contra el modelo directo.
