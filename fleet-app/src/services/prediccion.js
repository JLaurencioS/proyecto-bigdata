// Arma la predicción de un despacho: distancia + clima por defecto + ml-service.
const HORA_MS = 3_600_000;
const DIST_MIN_KM = 0.3;  // mismo piso de limpieza que loader.py
const DIST_MAX_KM = 150;  // límite del contrato del ml-service

const fmtHoraNY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "numeric",
  hourCycle: "h23",
});
const horaNY = (date) => Number(fmtHoraNY.format(date));

/**
 * distancias: contenido de data/distancias.json (o null)
 * clima:      contenido de data/clima_por_hora.json (o null)
 * horizonHoras: horas que se piden al batch (24, máx. 48 del ml-service)
 * ventanaHoras: se recomienda la mejor salida entre departure y departure + ventana
 */
export function createPrediccionService({
  client,
  distancias = null,
  clima = null,
  horizonHoras = 24,
  ventanaHoras = 12,
  logger = console,
} = {}) {
  const idx = new Map((distancias?.zones ?? []).map((z, i) => [z, i]));

  function distanciaKm(origen, destino) {
    const i = idx.get(origen), j = idx.get(destino);
    const km = i === undefined || j === undefined ? undefined : distancias.km[i][j];
    if (!Number.isFinite(km)) return null;
    return Math.min(Math.max(km, DIST_MIN_KM), DIST_MAX_KM);
  }

  /** Devuelve { predicted_duration_min, recommended_departure } (valores null si no hay predicción). */
  async function predecir({ origin_zone, dest_zone, departure }) {
    const vacio = { predicted_duration_min: null, recommended_departure: null };
    if (!client || !(departure instanceof Date) || Number.isNaN(departure.getTime())) return vacio;

    const km = distanciaKm(origin_zone, dest_zone);
    if (km === null) {
      logger.warn(`[prediccion] sin distancia para ${origin_zone}->${dest_zone}; se guarda sin predicción`);
      return vacio;
    }

    const horas = Array.from({ length: horizonHoras }, (_, h) => new Date(departure.getTime() + h * HORA_MS));
    const items = horas.map((t) => ({
      origin_zone,
      dest_zone,
      distance_km: km,
      datetime: t.toISOString(), // con "Z": el ml-service la convierte a hora de NY
      ...(clima?.by_hour?.[horaNY(t)] ?? {}), // sin clima -> el ml-service usa sus valores neutros
    }));

    const pred = await client.predictBatch(items);
    if (!pred) return vacio;

    // pred[0] = duración si sale a la hora pedida; la recomendación mira la ventana
    const limite = Math.min(ventanaHoras, horizonHoras - 1);
    let mejor = 0;
    for (let h = 1; h <= limite; h++) if (pred[h] < pred[mejor]) mejor = h; // empate -> la más temprana
    return { predicted_duration_min: pred[0], recommended_departure: horas[mejor] };
  }

  return { predecir, distanciaKm };
}
