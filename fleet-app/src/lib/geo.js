// Utilidades geográficas (sin dependencias). Coordenadas GeoJSON: [lon, lat] en WGS84.
const R_TIERRA_KM = 6371.0088;
const rad = (g) => (g * Math.PI) / 180;

/** Distancia haversine en km entre dos puntos {lat, lon}. */
export function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_TIERRA_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Centroide de un anillo (fórmula del polígono) en un plano local equirectangular.
// A escala de ciudad el error frente a un centroide geodésico es despreciable.
function anillo(coords, lat0) {
  const k = Math.cos(rad(lat0));
  let a2 = 0, cx = 0, cy = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const x0 = coords[i][0] * k, y0 = coords[i][1];
    const x1 = coords[i + 1][0] * k, y1 = coords[i + 1][1];
    const cr = x0 * y1 - x1 * y0;
    a2 += cr;
    cx += (x0 + x1) * cr;
    cy += (y0 + y1) * cr;
  }
  if (a2 === 0) return null;
  return { area: a2 / 2, x: cx / (3 * a2) / k, y: cy / (3 * a2) };
}

/** Centroide {lat, lon} de un Polygon o MultiPolygon (ponderado por área, descontando huecos). */
export function centroide(geometry) {
  const polys =
    geometry?.type === "Polygon" ? [geometry.coordinates]
    : geometry?.type === "MultiPolygon" ? geometry.coordinates
    : null;
  if (!polys) return null;

  const lat0 = polys[0]?.[0]?.[0]?.[1];
  if (typeof lat0 !== "number") return null;

  let A = 0, X = 0, Y = 0;
  for (const poly of polys) {
    poly.forEach((ring, i) => {
      const c = anillo(ring, lat0);
      if (!c) return;
      const signo = i === 0 ? 1 : -1; // anillo exterior suma, huecos restan
      const area = Math.abs(c.area) * signo;
      A += area; X += c.x * area; Y += c.y * area;
    });
  }
  if (A === 0) return null;
  return { lat: Y / A, lon: X / A };
}
