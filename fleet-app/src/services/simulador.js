// Simulador de seguimiento: cuando un despacho pasa a "en_ruta" va guardando en la colección
// `posiciones` los puntos de una ruta simulada (uno cada pocos segundos). Al llegar al último
// punto, el despacho pasa solo a "completado".
// El recorrido se comprime: dura SIM_DURATION_SECONDS segundos reales, no la duración del viaje.
//
// Si el servidor se reinicia a mitad de un viaje, reanudar() lo continúa desde el último punto
// guardado (la ruta es determinista, ver ruta.js).
import { getDb } from "../config/db.js";
import { env } from "../config/env.js";
import { centroide } from "../lib/geo.js";
import { ajustarPuntos, calcularEsperas, generarRuta } from "./ruta.js";
import { createCalles } from "./calles.js";

// Rutas por calles ya consultadas (colección `rutas_calles`, una por par origen-destino)
const cacheMongo = {
  async get(clave) {
    return getDb().collection("rutas_calles").findOne({ _id: clave });
  },
  async set(clave, valor) {
    await getDb()
      .collection("rutas_calles")
      .updateOne({ _id: clave }, { $set: { ...valor, fetched_at: new Date() } }, { upsert: true });
  },
};
const calles = createCalles({ baseUrl: env.osrmUrl, timeoutMs: env.osrmTimeoutMs, cache: cacheMongo });

const activos = new Map(); // id (texto) -> { detenido, timer }
const MAX_ERRORES_SEGUIDOS = 5;

/** Marca el despacho como completado si sigue en ruta. */
async function completar(id) {
  return getDb()
    .collection("despachos")
    .findOneAndUpdate(
      { _id: id, status: "en_ruta" },
      { $set: { status: "completado", completed_at: new Date() } },
      { returnDocument: "after" }
    );
}

/**
 * Empieza (o reanuda) la simulación de un despacho que ya está en_ruta.
 * Devuelve true si quedó corriendo, false si no se pudo (p. ej. faltan las zonas).
 */
export async function iniciar(despacho, { logger = console } = {}) {
  const key = despacho._id.toString();
  if (activos.has(key)) return true;

  const zonas = await getDb()
    .collection("zonas")
    .find({ zone_id: { $in: [despacho.origin_zone, despacho.dest_zone] } }, { projection: { zone_id: 1, geometry: 1 } })
    .toArray();
  const centro = new Map(zonas.map((z) => [z.zone_id, centroide(z.geometry)]));
  const origen = centro.get(despacho.origin_zone);
  const destino = centro.get(despacho.dest_zone);
  if (!origen || !destino) {
    logger.warn(`[simulador] sin geometría para ${despacho.origin_zone}->${despacho.dest_zone}; no se simula`);
    return false;
  }

  // Ruta por calles (OSRM). Si el servicio falla se usa la curva simulada de ruta.js.
  const porCalles = await calles.rutaPorCalles(origen, destino, {
    clave: `${despacho.origin_zone}-${despacho.dest_zone}`,
  });
  let ruta;
  if (porCalles) {
    ruta = ajustarPuntos(porCalles.points, env.simPuntos);
  } else {
    logger.warn(`[simulador] sin ruta por calles para ${despacho.origin_zone}->${despacho.dest_zone}; se usa una curva aproximada`);
    ruta = generarRuta(origen, destino, { semilla: key, puntos: env.simPuntos });
  }
  const posiciones = getDb().collection("posiciones");
  let seq = await posiciones.countDocuments({ despacho_id: despacho._id }); // reanuda donde quedó
  // Espera tras cada punto proporcional al tramo: velocidad constante aunque los vértices estén desiguales
  const esperas = calcularEsperas(ruta, env.simDuracionSeg * 1000);

  // Desde aquí hasta activos.set no hay más await: comprobar y registrar sin ceder el turno evita arrancar dos veces
  if (activos.has(key)) return true;
  const estado = { detenido: false, timer: null };
  activos.set(key, estado);
  let errores = 0;

  const paso = async () => {
    if (estado.detenido) return;
    try {
      if (seq < ruta.length) {
        const { lat, lon } = ruta[seq];
        await posiciones.insertOne({ despacho_id: despacho._id, seq, lat, lon, ts: new Date() });
        seq++;
      }
      errores = 0;
      if (seq >= ruta.length) {
        await completar(despacho._id); // si lo cancelaron justo antes, no hace nada
        activos.delete(key);
        return;
      }
    } catch (err) {
      if (err?.code === 11000) {
        seq++; // ese punto ya existía (reanudación): sigue con el siguiente
      } else if (++errores >= MAX_ERRORES_SEGUIDOS) {
        logger.warn(`[simulador] ${key}: se detiene tras ${errores} errores seguidos: ${err.message}`);
        activos.delete(key);
        return;
      }
    }
    const espera = esperas[Math.max(0, Math.min(seq - 1, esperas.length - 1))];
    if (!estado.detenido) estado.timer = setTimeout(paso, espera);
  };
  estado.timer = setTimeout(paso, 0);
  return true;
}

/** Detiene la simulación (cancelado, completado a mano, etc.). */
export function detener(id) {
  const key = id.toString();
  const estado = activos.get(key);
  if (!estado) return;
  estado.detenido = true;
  clearTimeout(estado.timer);
  activos.delete(key);
}

/** Al arrancar el servidor: continúa los viajes que se quedaron en_ruta. */
export async function reanudar({ logger = console } = {}) {
  const enRuta = await getDb().collection("despachos").find({ status: "en_ruta" }).toArray();
  for (const d of enRuta) await iniciar(d, { logger });
  if (enRuta.length) logger.log(`[simulador] reanudados ${enRuta.length} viaje(s) en ruta`);
}

export const _activos = activos; // solo para pruebas
