// Cliente HTTP del ml-service. Nunca lanza: ante cualquier fallo (red, timeout,
// 4xx/5xx, JSON inválido) devuelve null para que el despacho se guarde igual.
export function createMlClient({ baseUrl, timeoutMs = 2000, fetchImpl = fetch, logger = console } = {}) {
  const base = baseUrl ? baseUrl.replace(/\/+$/, "") : null;

  async function post(pathname, body) {
    if (!base) return null; // ML_SERVICE_URL vacío = integración desactivada
    try {
      const res = await fetchImpl(`${base}${pathname}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        let detalle = "";
        try {
          const j = await res.json();
          detalle = ` ${j?.error?.code ?? ""} ${j?.error?.message ?? ""}`.trimEnd();
        } catch { /* cuerpo no JSON */ }
        logger.warn(`[ml-service] ${pathname} respondió HTTP ${res.status}${detalle}`);
        return null;
      }
      return await res.json();
    } catch (err) {
      const motivo = err?.name === "TimeoutError" ? `timeout (${timeoutMs} ms)` : err?.cause?.code || err?.message;
      logger.warn(`[ml-service] ${pathname} falló: ${motivo}`);
      return null;
    }
  }

  return {
    /** items: lista de objetos del contrato /predict. Devuelve number[] o null. */
    async predictBatch(items) {
      const data = await post("/predict/batch", { items });
      const p = data?.predictions;
      return Array.isArray(p) && p.length === items.length && p.every(Number.isFinite) ? p : null;
    },
  };
}
