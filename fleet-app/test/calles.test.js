import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createCalles } from "../src/services/calles.js";
import { ajustarPuntos, calcularEsperas } from "../src/services/ruta.js";
import { haversineKm } from "../src/lib/geo.js";

const silencio = { warn() {} };
const A = { lat: 40.7536, lon: -73.9832 };
const B = { lat: 40.6413, lon: -73.7781 };

// Calles tipo Manhattan: tramo recto largo, esquina, otro tramo recto largo (con muchos vértices)
function escalera(pasos = 40) {
  const pts = [];
  for (let i = 0; i <= pasos; i++) pts.push({ lat: 40.70, lon: -74.00 + i * 0.001 }); // este
  for (let i = 1; i <= pasos; i++) pts.push({ lat: 40.70 + i * 0.001, lon: -74.00 + pasos * 0.001 }); // norte
  return pts;
}
const distMinAPolilinea = (p, poli) => Math.min(...poli.map((q) => haversineKm(p, q)));

/** OSRM falso con el mismo formato de respuesta que el real. */
async function fakeOsrm(responder) {
  const llamadas = [];
  const server = http.createServer((req, res) => { llamadas.push(req.url); responder(req, res); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, llamadas, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
const ok = (res, coords) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ code: "Ok", routes: [{ distance: 12345.6, duration: 900.2, geometry: { type: "LineString", coordinates: coords } }] }));
};

test("pide a OSRM con lon,lat y devuelve la polilínea como {lat, lon}", async () => {
  const poli = escalera(5);
  const osrm = await fakeOsrm((_q, res) => ok(res, poli.map((p) => [p.lon, p.lat])));
  try {
    const c = createCalles({ baseUrl: osrm.url, logger: silencio });
    const r = await c.rutaPorCalles(A, B);
    assert.match(osrm.llamadas[0], /^\/route\/v1\/driving\/-73\.983200,40\.753600;-73\.778100,40\.641300\?/);
    assert.match(osrm.llamadas[0], /overview=full/);
    assert.match(osrm.llamadas[0], /geometries=geojson/);
    assert.deepEqual(r.points[0], poli[0]);
    assert.equal(r.points.length, poli.length);
    assert.equal(r.distance_m, 12345.6);
    assert.equal(r.from_cache, false);
  } finally { await osrm.close(); }
});

test("la caché evita repetir la consulta", async () => {
  const osrm = await fakeOsrm((_q, res) => ok(res, [[-74, 40.7], [-73.99, 40.71]]));
  const memoria = new Map();
  const cache = { get: async (k) => memoria.get(k) ?? null, set: async (k, v) => void memoria.set(k, JSON.parse(JSON.stringify(v))) };
  try {
    const c = createCalles({ baseUrl: osrm.url, cache, logger: silencio });
    const r1 = await c.rutaPorCalles(A, B, { clave: "132-161" });
    const r2 = await c.rutaPorCalles(A, B, { clave: "132-161" });
    assert.equal(osrm.llamadas.length, 1);
    assert.equal(r1.from_cache, false);
    assert.equal(r2.from_cache, true);
    assert.deepEqual(r2.points, r1.points);
  } finally { await osrm.close(); }
});

test("una caché que falla no impide devolver la ruta", async () => {
  const osrm = await fakeOsrm((_q, res) => ok(res, [[-74, 40.7], [-73.99, 40.71]]));
  const cache = { get: async () => { throw new Error("mongo caído"); }, set: async () => { throw new Error("mongo caído"); } };
  try {
    const r = await createCalles({ baseUrl: osrm.url, cache, logger: silencio }).rutaPorCalles(A, B, { clave: "x" });
    assert.equal(r.points.length, 2);
  } finally { await osrm.close(); }
});

test("fallos de OSRM -> null (NoRoute, HTTP 500, JSON raro, timeout, caído, desactivado)", async () => {
  const casos = [
    (_q, res) => { res.writeHead(200); res.end(JSON.stringify({ code: "NoRoute", routes: [] })); },
    (_q, res) => { res.writeHead(500); res.end("boom"); },
    (_q, res) => { res.writeHead(200); res.end("no es json"); },
    (_q, res) => { res.writeHead(200); res.end(JSON.stringify({ code: "Ok", routes: [{ geometry: { coordinates: [[1, 2]] } }] })); },
  ];
  for (const responder of casos) {
    const osrm = await fakeOsrm(responder);
    try { assert.equal(await createCalles({ baseUrl: osrm.url, logger: silencio }).rutaPorCalles(A, B), null); }
    finally { await osrm.close(); }
  }
  const lento = await fakeOsrm(() => { /* nunca responde */ });
  try { assert.equal(await createCalles({ baseUrl: lento.url, timeoutMs: 150, logger: silencio }).rutaPorCalles(A, B), null); }
  finally { await lento.close(); }
  assert.equal(await createCalles({ baseUrl: "http://127.0.0.1:1", logger: silencio }).rutaPorCalles(A, B), null);
  assert.equal(await createCalles({ baseUrl: "", logger: silencio }).rutaPorCalles(A, B), null);
});

test("ajustarPuntos devuelve exactamente n puntos, conserva extremos y esquina", () => {
  const poli = escalera(40); // 81 vértices con UNA esquina
  const esquina = { lat: 40.70, lon: -74.00 + 40 * 0.001 };
  for (const n of [5, 12, 30]) {
    const r = ajustarPuntos(poli, n);
    assert.equal(r.length, n);
    assert.deepEqual(r[0], poli[0]);
    assert.deepEqual(r[n - 1], poli[poli.length - 1]);
    assert.ok(r.some((p) => p.lat === esquina.lat && p.lon === esquina.lon), `n=${n}: perdió la esquina`);
  }
});

test("ajustarPuntos: con pocos vértices completa hasta n sin salirse de la ruta", () => {
  const poli = [{ lat: 40.70, lon: -74.00 }, { lat: 40.70, lon: -73.99 }, { lat: 40.71, lon: -73.99 }];
  const r = ajustarPuntos(poli, 20);
  assert.equal(r.length, 20);
  assert.deepEqual(r[0], poli[0]);
  assert.deepEqual(r[19], poli[2]);
  for (const p of r) assert.ok(p.lat === 40.70 || p.lon === -73.99, "punto fuera de las calles");
});

test("ajustarPuntos: sin duplicados consecutivos, rutas enormes y entradas inválidas", () => {
  const dup = [{ lat: 1, lon: 1 }, { lat: 1, lon: 1 }, { lat: 1, lon: 2 }];
  assert.equal(ajustarPuntos(dup, 2).length, 2);
  const enorme = Array.from({ length: 6000 }, (_, i) => ({ lat: 40 + Math.sin(i / 50) * 0.01, lon: -74 + i * 0.0001 }));
  assert.equal(ajustarPuntos(enorme, 150).length, 150);
  assert.throws(() => ajustarPuntos(escalera(3), 1), RangeError);
  assert.throws(() => ajustarPuntos([{ lat: 1, lon: 1 }], 5), RangeError);
});

test("ajustarPuntos sigue las calles mejor que una línea recta", () => {
  const poli = escalera(40);
  const r = ajustarPuntos(poli, 12);
  const peorAjuste = Math.max(...r.map((p) => distMinAPolilinea(p, poli)));
  assert.ok(peorAjuste < 0.001, "los puntos son vértices de la ruta original");
  assert.ok(haversineKm(r[0], r[11]) < r.reduce((s, p, i) => (i ? s + haversineKm(r[i - 1], p) : 0), 0) * 0.8,
    "la ruta debe doblar en la esquina, no ser una recta");
});

test("calcularEsperas: proporcional al tramo, suma ~total y mínimo respetado", () => {
  const ruta = [{ lat: 40, lon: -74 }, { lat: 40, lon: -73.99 }, { lat: 40, lon: -73.97 }]; // tramos 1:2
  const e = calcularEsperas(ruta, 3000, 50);
  assert.equal(e.length, 2);
  assert.ok(Math.abs(e[1] / e[0] - 2) < 0.05);
  assert.ok(Math.abs(e[0] + e[1] - 3000) <= 2);
  const minimo = calcularEsperas([{ lat: 40, lon: -74 }, { lat: 40, lon: -74.00001 }, { lat: 40, lon: -73 }], 1000, 50);
  assert.equal(minimo[0], 50);
});
