import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createMlClient } from "../src/services/ml-client.js";
import { createPrediccionService } from "../src/services/prediccion.js";
import { centroide, haversineKm } from "../src/lib/geo.js";

const silencio = { warn() {} };
const DIST = { zones: [132, 161, 233], km: [[0, 26.33, 40], [26.33, 0, 12], [40, 12, 0]] };
const CLIMA = { by_hour: Object.fromEntries(Array.from({ length: 24 }, (_, h) => [h, { temp_c: h, precip_mm: 0, wind_kmh: 10, humidity_pct: 60 }])) };

/** ml-service falso: `responder(body, res)` decide qué contestar. */
async function fakeMl(responder) {
  const llamadas = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      llamadas.push({ url: req.url, body });
      responder(body, res);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    llamadas,
    close: () => server.closeAllConnections() || new Promise((r) => server.close(r)),
  };
}
const json = (res, status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
const servicio = (url, extra = {}, timeoutMs = 2000) =>
  createPrediccionService({ client: createMlClient({ baseUrl: url, timeoutMs, logger: silencio }), distancias: DIST, clima: CLIMA, logger: silencio, ...extra });
const salida = new Date("2024-01-20T18:00:00Z"); // 13:00 en Nueva York

test("pide 24 horas en una sola llamada, con distancia y clima por hora de NY", async () => {
  const ml = await fakeMl((b, res) => json(res, 200, { predictions: b.items.map(() => 30), model_version: "v1" }));
  try {
    const r = await servicio(ml.url).predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
    assert.equal(ml.llamadas.length, 1);
    assert.equal(ml.llamadas[0].url, "/predict/batch");
    const items = ml.llamadas[0].body.items;
    assert.equal(items.length, 24);
    assert.equal(items[0].distance_km, 26.33);
    assert.equal(items[0].datetime, "2024-01-20T18:00:00.000Z");
    assert.equal(items[0].temp_c, 13);   // clima de la hora 13 (NY), no de la 18 (UTC)
    assert.equal(items[11].temp_c, 0);   // 18:00Z + 11 h = 00:00 NY
    assert.equal(r.predicted_duration_min, 30);
    assert.equal(r.recommended_departure.getTime(), salida.getTime()); // empate -> la más temprana
  } finally { await ml.close(); }
});

test("recomienda la hora de menor duración dentro de la ventana de 12 h", async () => {
  const preds = Array.from({ length: 24 }, () => 40);
  preds[0] = 45; preds[5] = 31; preds[20] = 10; // el 20 es mejor pero queda fuera de la ventana
  const ml = await fakeMl((_b, res) => json(res, 200, { predictions: preds, model_version: "v1" }));
  try {
    const r = await servicio(ml.url).predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
    assert.equal(r.predicted_duration_min, 45);
    assert.equal(r.recommended_departure.getTime(), salida.getTime() + 5 * 3_600_000);
  } finally { await ml.close(); }
});

test("la hora 12 entra en la ventana y la 13 no", async () => {
  const preds = Array.from({ length: 24 }, () => 40);
  preds[12] = 20; preds[13] = 1;
  const ml = await fakeMl((_b, res) => json(res, 200, { predictions: preds }));
  try {
    const r = await servicio(ml.url).predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
    assert.equal(r.recommended_departure.getTime(), salida.getTime() + 12 * 3_600_000);
  } finally { await ml.close(); }
});

test("timeout -> null sin lanzar error", async () => {
  const ml = await fakeMl(() => { /* nunca responde */ });
  try {
    const t0 = Date.now();
    const r = await servicio(ml.url, {}, 150).predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
    assert.deepEqual(r, { predicted_duration_min: null, recommended_departure: null });
    assert.ok(Date.now() - t0 < 1500);
  } finally { await ml.close(); }
});

test("ml-service caído (conexión rechazada) -> null", async () => {
  const r = await servicio("http://127.0.0.1:1").predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
  assert.deepEqual(r, { predicted_duration_min: null, recommended_departure: null });
});

test("422 del ml-service (zona no soportada) -> null", async () => {
  const ml = await fakeMl((_b, res) => json(res, 422, { error: { code: "ZONE_NOT_SUPPORTED", message: "x" } }));
  try {
    const r = await servicio(ml.url).predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
    assert.equal(r.predicted_duration_min, null);
  } finally { await ml.close(); }
});

test("respuesta con tamaño incorrecto -> null", async () => {
  const ml = await fakeMl((_b, res) => json(res, 200, { predictions: [1, 2, 3] }));
  try {
    const r = await servicio(ml.url).predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
    assert.equal(r.predicted_duration_min, null);
  } finally { await ml.close(); }
});

test("zona sin distancia -> null y ni siquiera llama al ml-service", async () => {
  const ml = await fakeMl((_b, res) => json(res, 200, { predictions: [] }));
  try {
    const r = await servicio(ml.url).predecir({ origin_zone: 132, dest_zone: 999, departure: salida });
    assert.equal(r.predicted_duration_min, null);
    assert.equal(ml.llamadas.length, 0);
  } finally { await ml.close(); }
});

test("ML_SERVICE_URL vacío desactiva la integración", async () => {
  const r = await servicio("").predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
  assert.deepEqual(r, { predicted_duration_min: null, recommended_departure: null });
});

test("sin clima se omiten los campos y el ml-service usa sus valores neutros", async () => {
  const ml = await fakeMl((b, res) => json(res, 200, { predictions: b.items.map(() => 20) }));
  try {
    await servicio(ml.url, { clima: null }).predecir({ origin_zone: 132, dest_zone: 161, departure: salida });
    assert.equal("temp_c" in ml.llamadas[0].body.items[0], false);
  } finally { await ml.close(); }
});

test("horario de verano: 17:00Z de julio = 13:00 NY", async () => {
  const ml = await fakeMl((b, res) => json(res, 200, { predictions: b.items.map(() => 20) }));
  try {
    await servicio(ml.url).predecir({ origin_zone: 132, dest_zone: 161, departure: new Date("2024-07-20T17:00:00Z") });
    assert.equal(ml.llamadas[0].body.items[0].temp_c, 13);
  } finally { await ml.close(); }
});

test("geo: haversine y centroide", () => {
  assert.ok(Math.abs(haversineKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - 111.19) < 0.05);
  const c = centroide({ type: "Polygon", coordinates: [[[-74, 40], [-73, 40], [-73, 41], [-74, 41], [-74, 40]]] });
  assert.ok(Math.abs(c.lat - 40.5) < 1e-6 && Math.abs(c.lon + 73.5) < 1e-6);
  assert.equal(centroide({ type: "Point", coordinates: [0, 0] }), null);
});
