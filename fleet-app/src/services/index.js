// Instancia única que usan las rutas. Los datos auxiliares son opcionales:
// si faltan se avisa al arrancar y los despachos se guardan sin predicción.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { createMlClient } from "./ml-client.js";
import { createPrediccionService } from "./prediccion.js";

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data");

function leerJson(nombre, ayuda) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, nombre), "utf8"));
  } catch {
    console.warn(`[prediccion] no se pudo leer data/${nombre}. ${ayuda}`);
    return null;
  }
}

export const prediccion = createPrediccionService({
  client: createMlClient({ baseUrl: env.mlServiceUrl, timeoutMs: env.mlTimeoutMs }),
  distancias: leerJson("distancias.json", "Genera con: npm run build:distancias -- <taxi_zones.geojson>"),
  clima: leerJson("clima_por_hora.json", "Genera con: python data/clima_por_hora.py (sin él se usa el clima neutro del ml-service)"),
  ventanaHoras: env.recommendWindowHours,
});
