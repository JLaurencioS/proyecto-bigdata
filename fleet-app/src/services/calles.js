// Ruta POR CALLES entre dos puntos usando OSRM (motor de enrutamiento sobre OpenStreetMap).
// Por defecto usa el servidor de demostración público (https://router.project-osrm.org): es gratis y
// sin clave, pero es solo para pruebas/uso ligero. Para algo serio, monta tu propio OSRM y cambia OSRM_URL.
//
// Nunca lanza: ante cualquier fallo (red, timeout, HTTP != 200, "NoRoute", JSON raro) devuelve null
// y quien llama usa la curva de respaldo. Las rutas ya consultadas se guardan en `cache`
// (colección de Mongo) para no repetir la consulta y para que un viaje reanudado use la misma ruta.
export function createCalles({ baseUrl, timeoutMs = 5000, fetchImpl = fetch, cache = null, logger = console } = {}) {
  const base = baseUrl ? baseUrl.replace(/\/+$/, "") : null;
  const fmt = (n) => Number(n).toFixed(6);

  async function consultar(origen, destino) {
    // OSRM recibe lon,lat (al revés que Leaflet)
    const url =
      `${base}/route/v1/driving/${fmt(origen.lon)},${fmt(origen.lat)};${fmt(destino.lon)},${fmt(destino.lat)}` +
      `?overview=full&geometries=geojson&steps=false&alternatives=false`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.code !== "Ok") throw new Error(`OSRM ${data?.code ?? "sin código"}`);
    const ruta = data.routes?.[0];
    const coords = ruta?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2 || !coords.every((c) => Number.isFinite(c?.[0]) && Number.isFinite(c?.[1]))) {
      throw new Error("geometría inválida");
    }
    return {
      points: coords.map(([lon, lat]) => [lat, lon]), // se guarda compacto como [lat, lon]
      distance_m: Number.isFinite(ruta.distance) ? ruta.distance : null,
      duration_s: Number.isFinite(ruta.duration) ? ruta.duration : null,
    };
  }

  const aPuntos = (r) => ({ ...r, points: r.points.map(([lat, lon]) => ({ lat, lon })) });

  return {
    /**
     * origen, destino: {lat, lon} · clave: texto estable para la caché (p. ej. "132-161")
     * Devuelve { points: [{lat, lon}...], distance_m, duration_s, from_cache } o null.
     */
    async rutaPorCalles(origen, destino, { clave } = {}) {
      if (!base) return null; // OSRM_URL vacío = desactivado
      try {
        if (cache && clave) {
          const guardada = await cache.get(clave).catch(() => null);
          if (guardada?.points?.length >= 2) return { ...aPuntos(guardada), from_cache: true };
        }
        const r = await consultar(origen, destino);
        if (cache && clave) await cache.set(clave, r).catch((e) => logger.warn(`[calles] no se pudo guardar en caché: ${e.message}`));
        return { ...aPuntos(r), from_cache: false };
      } catch (err) {
        const motivo = err?.name === "TimeoutError" ? `timeout (${timeoutMs} ms)` : err?.cause?.code || err?.message;
        logger.warn(`[calles] OSRM falló: ${motivo}`);
        return null;
      }
    },
  };
}
