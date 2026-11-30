import { test } from "node:test";
import assert from "node:assert/strict";
import { generarRuta } from "../src/services/ruta.js";
import { haversineKm } from "../src/lib/geo.js";

const A = { lat: 40.7536, lon: -73.9832 }; // Midtown
const B = { lat: 40.6413, lon: -73.7781 }; // JFK

test("la ruta empieza en el origen, termina en el destino y tiene los puntos pedidos", () => {
  const r = generarRuta(A, B, { semilla: "abc", puntos: 25 });
  assert.equal(r.length, 25);
  assert.deepEqual(r[0], A);
  assert.deepEqual(r[24], B);
});

test("es determinista: misma semilla, misma ruta; otra semilla, otra curva", () => {
  const r1 = generarRuta(A, B, { semilla: "abc", puntos: 30 });
  const r2 = generarRuta(A, B, { semilla: "abc", puntos: 30 });
  const r3 = generarRuta(A, B, { semilla: "xyz", puntos: 30 });
  assert.deepEqual(r1, r2);
  assert.notDeepEqual(r1[15], r3[15]);
});

test("avanza hacia el destino y no se aleja demasiado de la línea recta", () => {
  const r = generarRuta(A, B, { semilla: "abc", puntos: 40 });
  const directa = haversineKm(A, B);
  let largo = 0;
  for (let i = 1; i < r.length; i++) largo += haversineKm(r[i - 1], r[i]);
  assert.ok(largo >= directa, "la curva no puede ser más corta que la recta");
  assert.ok(largo < directa * 1.3, `demasiado larga: ${largo} vs ${directa}`);
  // la distancia al destino baja de forma (casi) monótona: nunca retrocede más de 5% de la recta
  for (let i = 1; i < r.length; i++) {
    assert.ok(haversineKm(r[i], B) <= haversineKm(r[i - 1], B) + directa * 0.05);
  }
});

test("rechaza menos de 2 puntos", () => {
  assert.throws(() => generarRuta(A, B, { puntos: 1 }), RangeError);
  assert.throws(() => generarRuta(A, B, { puntos: 2.5 }), RangeError);
});
