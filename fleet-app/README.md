# fleet-app

Prototipo de Smart Fleet Tracking: API Express + MongoDB (OpenAPI) y frontend con Leaflet.

## Puesta en marcha
```bash
cp .env.example .env      # completa MONGO_URI y secretos
npm install
npm run seed              # usuarios despachador1 / analista1
npm run load:zonas        # carga zonas GeoJSON (por defecto, una muestra pequeña)
npm run dev               # http://localhost:3000
```

## Zonas GeoJSON
`GET /api/zonas` devuelve un `FeatureCollection` (WGS84) con `zone_id`, `zone` y `borough`.
Para cargar las 263 zonas reales de TLC en formato GeoJSON WGS84:
```bash
npm run load:zonas -- ruta/o/url/taxi_zones.geojson
```
El script acepta propiedades `LocationID`/`location_id`/`zone_id`, `zone` y `borough`, es idempotente
(upsert por `zone_id`) y rechaza archivos con coordenadas proyectadas (p. ej. EPSG:2263).
`data/zonas.sample.geojson` es solo una muestra aproximada de 6 zonas para desarrollo.

## Frontend (`public/`)
Login por sesión, mapa Leaflet con las zonas, búsqueda, filtro por borough y panel de detalle.
Leaflet se sirve desde `node_modules` (`/vendor/leaflet`) para cumplir la CSP de helmet.

## Predicción de duración (ml-service)
`POST /api/despachos` llama al ml-service (carpeta `../ml-service`, puerto 8001) para llenar
`predicted_duration_min` y `recommended_departure`. Si el servicio no responde en 2 s, está caído o la zona
no está soportada, el despacho **se guarda igual** con ambos campos en `null`.

Preparación (una vez):
```bash
# 1) Distancias entre todas las zonas (haversine entre centroides x 1.3) -> data/distancias.json
npm run build:distancias -- ruta/o/url/taxi_zones.geojson   # las 263 zonas reales (recomendado)
npm run build:distancias -- --mongo                          # o desde la colección `zonas` de MongoDB
# 2) Clima medio por hora (ya incluido: data/clima_por_hora.json). Para regenerarlo:
python data/clima_por_hora.py data/trips_sample_joined.parquet
```
Variables (`.env`): `ML_SERVICE_URL` (vacío = desactivado), `ML_TIMEOUT_MS`, `RECOMMEND_WINDOW_HOURS`.
Pruebas del cliente/servicio de predicción: `npm test`.

Funcionamiento: se calcula la distancia de la zona origen a la destino y se hace **una** llamada a
`/predict/batch` con 24 horas consecutivas desde la salida. La duración prevista es la de la hora pedida y la
hora recomendada es la de menor duración dentro de las siguientes 12 h (si hay empate, la más temprana).

Limitaciones declaradas: la distancia es una aproximación (línea recta x 1.3, no una ruta real) y el clima
es el **promedio histórico por hora** de la muestra, no un pronóstico (más adelante puede cambiarse por Open-Meteo).


## Estado de las operaciones y ruta recorrida
El despachador cambia el estado desde la pestaña **Operaciones**:
`programado → en_ruta | cancelado` y `en_ruta → completado | cancelado`
(`PATCH /api/despachos/:id/estado`; cualquier otra transición responde 409).

Al pasar a `en_ruta` arranca un **simulador** (`src/services/simulador.js`): guarda en la colección
`posiciones` los puntos de una ruta y, al llegar al último, completa la operación sola. La ruta **sigue las
calles reales**: se pide a OSRM (`src/services/calles.js`, sobre OpenStreetMap) entre los centroides de la zona
de origen y la de destino, y se reduce a `SIM_POINTS` puntos (150 por defecto, máx. 500) conservando las
esquinas (`ajustarPuntos` en `ruta.js`). Cada ruta consultada se guarda en la colección `rutas_calles`, así un
par origen-destino solo se consulta una vez. Si OSRM no responde (sin internet, timeout de `OSRM_TIMEOUT_MS`),
se usa una curva aproximada que **no** sigue calles, y el viaje no falla.
El viaje se comprime: dura `SIM_DURATION_SECONDS` segundos reales (30 por defecto) y el vehículo avanza a
velocidad constante. Si el servidor se reinicia a mitad de un viaje, continúa desde el último punto.

Limitaciones: `OSRM_URL` apunta por defecto al servidor de demostración público de OSRM (gratis, sin clave, pero
solo para pruebas y uso ligero; sin garantías). Para uso real, monta tu propio OSRM y cambia `OSRM_URL`. La ruta
va de centroide a centroide (el punto se ajusta a la calle más cercana), no de una dirección exacta a otra.
Para mayor precisión visual sube `SIM_POINTS` (más puntos = más escrituras en MongoDB por viaje).

`GET /api/despachos/:id/ruta` devuelve los puntos guardados; el botón **Ver ruta** de cada fila los dibuja en
el mapa (en vivo mientras la operación está en ruta). El despachador solo ve sus operaciones; el analista, todas.
Para usar posiciones reales de un GPS bastaría con reemplazar el simulador por un endpoint que inserte en
`posiciones` (`despacho_id`, `seq`, `lat`, `lon`, `ts`).
