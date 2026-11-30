// Rutas simuladas de un despacho.
// generarRuta(): curva suave entre los centroides de origen y destino. Es una APROXIMACIÓN (no sigue
// calles); solo se usa de respaldo cuando el servicio de rutas por calles (calles.js) no responde.
// Es determinista: el mismo despacho (misma semilla) siempre produce la misma ruta,
// así el simulador puede reanudarse tras un reinicio del servidor sin "saltos".

import { haversineKm } from "../lib/geo.js";

const rad = (g) => (g * Math.PI) / 180;

// Hash de texto -> entero de 32 bits (semilla del generador)
function hash(texto) {
  let h = 1779033703 ^ texto.length;
  for (let i = 0; i < texto.length; i++) {
    h = Math.imul(h ^ texto.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return h >>> 0;
}

// mulberry32: generador pseudoaleatorio con semilla
function prng(semilla) {
  let a = semilla;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * origen, destino: {lat, lon}
 * semilla: texto (id del despacho)
 * puntos: cantidad de posiciones de la ruta (>= 2)
 * Devuelve [{lat, lon}, ...] con el primer punto = origen y el último = destino.
 */
export function generarRuta(origen, destino, { semilla = "", puntos = 40 } = {}) {
  if (!Number.isInteger(puntos) || puntos < 2) throw new RangeError("puntos debe ser un entero >= 2");
  const rnd = prng(hash(String(semilla)));

  // Plano local: la longitud se escala por cos(lat) para que "perpendicular" sea real
  const k = Math.cos(rad((origen.lat + destino.lat) / 2));
  const ax = origen.lon * k, ay = origen.lat;
  const bx = destino.lon * k, by = destino.lat;
  const dx = bx - ax, dy = by - ay;
  const largo = Math.hypot(dx, dy) || 1e-9;
  const nx = -dy / largo, ny = dx / largo; // vector unitario perpendicular

  // Punto de control de una curva de Bézier cuadrática: se desvía a un lado del trayecto
  const lado = rnd() < 0.5 ? -1 : 1;
  const desvio = largo * (0.08 + rnd() * 0.12) * lado;
  const cx = (ax + bx) / 2 + nx * desvio;
  const cy = (ay + by) / 2 + ny * desvio;

  const ruta = [];
  for (let i = 0; i < puntos; i++) {
    const t = i / (puntos - 1);
    const u = 1 - t;
    let x = u * u * ax + 2 * u * t * cx + t * t * bx;
    let y = u * u * ay + 2 * u * t * cy + t * t * by;
    if (i > 0 && i < puntos - 1) {
      // pequeña irregularidad para que no parezca una curva perfecta
      const j = (rnd() - 0.5) * 0.01 * largo;
      x += nx * j;
      y += ny * j;
    }
    ruta.push({ lat: y, lon: x / k });
  }
  // Extremos exactos (evita error de redondeo)
  ruta[0] = { lat: origen.lat, lon: origen.lon };
  ruta[puntos - 1] = { lat: destino.lat, lon: destino.lon };
  return ruta;
}

// ---------------------------------------------------------------------------
// Ruta por calles: la polilínea real (cientos de vértices) se reduce o se completa a
// EXACTAMENTE `n` puntos conservando su forma, para que el simulador guarde `n` posiciones.
// ---------------------------------------------------------------------------
const TOPE_PREVIO = 3000; // si llega más, se adelgaza uniformemente antes de simplificar (rapidez)

function areaTriangulo(a, b, c, k) {
  const ax = a.lon * k, bx = b.lon * k, cx = c.lon * k;
  return Math.abs((bx - ax) * (c.lat - a.lat) - (cx - ax) * (b.lat - a.lat)) / 2;
}

/**
 * poli: [{lat, lon}, ...]  ·  n: entero >= 2
 * Devuelve exactamente n puntos. Si la polilínea tiene más, quita los vértices menos
 * importantes (Visvalingam-Whyatt: los que menos cambian la forma, o sea los de tramos rectos,
 * y conserva las esquinas). Si tiene menos, parte los tramos más largos por la mitad.
 * El primer y el último punto nunca se tocan.
 */
export function ajustarPuntos(poli, n) {
  if (!Number.isInteger(n) || n < 2) throw new RangeError("n debe ser un entero >= 2");
  let pts = poli.filter((p, i) => i === 0 || p.lat !== poli[i - 1].lat || p.lon !== poli[i - 1].lon);
  if (pts.length < 2) throw new RangeError("la polilínea necesita al menos 2 puntos distintos");

  const tope = Math.max(TOPE_PREVIO, n);
  if (pts.length > tope) {
    const m0 = pts.length;
    pts = Array.from({ length: tope }, (_, i) => pts[Math.round((i * (m0 - 1)) / (tope - 1))]);
  }

  const m = pts.length;
  if (m > n) {
    const k = Math.cos(rad((pts[0].lat + pts[m - 1].lat) / 2));
    const prev = Array.from({ length: m }, (_, i) => i - 1);
    const next = Array.from({ length: m }, (_, i) => i + 1);
    const area = new Float64Array(m).fill(Infinity);
    const vivo = new Uint8Array(m).fill(1);
    for (let i = 1; i < m - 1; i++) area[i] = areaTriangulo(pts[i - 1], pts[i], pts[i + 1], k);

    for (let quedan = m; quedan > n; quedan--) {
      let mejor = -1, menor = Infinity;
      for (let i = 1; i < m - 1; i++) if (vivo[i] && area[i] < menor) { menor = area[i]; mejor = i; }
      vivo[mejor] = 0;
      const p = prev[mejor], q = next[mejor];
      next[p] = q; prev[q] = p;
      if (p > 0) area[p] = areaTriangulo(pts[prev[p]], pts[p], pts[q], k);
      if (q < m - 1) area[q] = areaTriangulo(pts[p], pts[q], pts[next[q]], k);
    }
    return pts.filter((_, i) => vivo[i]);
  }

  const out = pts.slice();
  while (out.length < n) {
    let j = 0, max = -1;
    for (let i = 0; i < out.length - 1; i++) {
      const d = haversineKm(out[i], out[i + 1]);
      if (d > max) { max = d; j = i; }
    }
    out.splice(j + 1, 0, { lat: (out[j].lat + out[j + 1].lat) / 2, lon: (out[j].lon + out[j + 1].lon) / 2 });
  }
  return out;
}

/**
 * Tiempo (ms) que el simulador espera DESPUÉS de colocar cada punto i (0..n-2) para pasar al
 * siguiente, proporcional a la distancia del tramo: así el vehículo avanza a velocidad constante
 * aunque los vértices de una ruta por calles estén muy desiguales (muchos en curvas, pocos en recta).
 * La suma es ~totalMs (cada espera tiene un mínimo de minMs).
 */
export function calcularEsperas(ruta, totalMs, minMs = 50) {
  const d = [];
  let largo = 0;
  for (let i = 1; i < ruta.length; i++) {
    const x = haversineKm(ruta[i - 1], ruta[i]);
    d.push(x);
    largo += x;
  }
  return d.map((x) => Math.max(minMs, Math.round(largo > 0 ? (totalMs * x) / largo : totalMs / d.length)));
}
