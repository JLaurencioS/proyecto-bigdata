// Calcula la distancia (km) entre los centroides de TODOS los pares de zonas
// (haversine x factor de recorrido urbano) y la guarda en data/distancias.json.
// Uso:
//   npm run build:distancias -- ruta/o/url/taxi_zones.geojson   (recomendado: las 263 zonas reales)
//   npm run build:distancias -- --mongo                         (lee la colección `zonas` de MongoDB)
//   npm run build:distancias                                    (data/zonas.sample.geojson, solo demo)
import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { centroide, haversineKm } from "../lib/geo.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, "../../data/distancias.json");
const FACTOR_URBANO = 1.3; // la ruta real es más larga que la línea recta

const arg = process.argv[2];
const pick = (p, ...keys) => keys.map((k) => p?.[k]).find((v) => v !== undefined && v !== null);

async function zonasDesdeGeoJSON(src) {
  const geo = /^https?:\/\//i.test(src)
    ? await (async () => {
        const res = await fetch(src);
        if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${src}`);
        return res.json();
      })()
    : JSON.parse(await fs.readFile(src, "utf8"));
  if (geo.type !== "FeatureCollection" || !Array.isArray(geo.features)) {
    throw new Error("El archivo no es un FeatureCollection GeoJSON");
  }
  const first = geo.features[0]?.geometry?.coordinates?.flat(3)?.[0];
  if (typeof first === "number" && Math.abs(first) > 180) {
    throw new Error("Las coordenadas no están en WGS84 (EPSG:4326). Reproyecta el archivo antes.");
  }
  return geo.features.map((f) => ({
    zone_id: Number(pick(f.properties || {}, "zone_id", "location_id", "LocationID", "OBJECTID")),
    geometry: f.geometry,
  }));
}

async function zonasDesdeMongo() {
  const { MongoClient } = await import("mongodb");
  if (!process.env.MONGO_URI) throw new Error("Falta MONGO_URI en .env");
  const client = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    return await client
      .db(process.env.MONGO_DB || "fleet")
      .collection("zonas")
      .find({}, { projection: { _id: 0, zone_id: 1, geometry: 1 } })
      .toArray();
  } finally {
    await client.close();
  }
}

try {
  const fuente =
    arg === "--mongo" ? "mongo:zonas" : arg || path.resolve(__dirname, "../../data/zonas.sample.geojson");
  const zonas = arg === "--mongo" ? await zonasDesdeMongo() : await zonasDesdeGeoJSON(fuente);

  const puntos = [];
  for (const z of zonas) {
    const c = Number.isInteger(z.zone_id) ? centroide(z.geometry) : null;
    if (c) puntos.push({ id: z.zone_id, ...c });
    else console.warn(`  ! zona ${z.zone_id} omitida (sin id o geometría válida)`);
  }
  if (puntos.length < 2) throw new Error("Se necesitan al menos 2 zonas con geometría válida");
  puntos.sort((a, b) => a.id - b.id);

  const km = puntos.map((a) =>
    puntos.map((b) => (a.id === b.id ? 0 : Math.round(haversineKm(a, b) * FACTOR_URBANO * 100) / 100))
  );

  const salida = {
    generated_at: new Date().toISOString(),
    source: typeof fuente === "string" ? path.basename(fuente) : "mongo",
    factor_urbano: FACTOR_URBANO,
    method: "haversine entre centroides x factor_urbano",
    zones: puntos.map((p) => p.id), // km[i][j] = distancia de zones[i] a zones[j]
    km,
  };
  await fs.writeFile(OUT, JSON.stringify(salida));
  console.log(`OK: ${puntos.length} zonas, ${puntos.length ** 2} pares -> ${OUT}`);
  if (puntos.length < 100) console.warn("Aviso: pocas zonas (muestra). Usa el GeoJSON completo de TLC para producción.");
} catch (err) {
  console.error("Error:", err.message);
  process.exit(1);
}
