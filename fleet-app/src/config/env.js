import "dotenv/config";

const required = ["MONGO_URI", "SESSION_SECRET"];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Faltan variables en .env: ${missing.join(", ")}`);
  process.exit(1);
}

const nodeEnv = process.env.NODE_ENV || "development";
const isProd = nodeEnv === "production";

if (process.env.SESSION_SECRET.length < 32) {
  console.error("SESSION_SECRET debe tener al menos 32 caracteres.");
  process.exit(1);
}

export const env = {
  nodeEnv,
  isProd,
  port: Number(process.env.PORT) || 3000,
  mongoUri: process.env.MONGO_URI,
  mongoDb: process.env.MONGO_DB || "fleet",
  sessionSecret: process.env.SESSION_SECRET,
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS) || 8,
  cookieSecure: process.env.COOKIE_SECURE === "true",
  trustProxy: process.env.TRUST_PROXY === "true",
  // ml-service: ML_SERVICE_URL vacío desactiva la integración (los despachos se guardan con null)
  mlServiceUrl: process.env.ML_SERVICE_URL ?? "http://127.0.0.1:8001",
  mlTimeoutMs: Number(process.env.ML_TIMEOUT_MS) || 2000,
  recommendWindowHours: Number(process.env.RECOMMEND_WINDOW_HOURS) || 12,
  // Simulador de ruta: segundos reales que dura un viaje simulado y puntos que guarda
  simDuracionSeg: Math.max(1, Number(process.env.SIM_DURATION_SECONDS) || 30),
  // Rutas por calles (OSRM). OSRM_URL vacío = desactivado (se usa la curva aproximada)
  osrmUrl: process.env.OSRM_URL ?? "https://router.project-osrm.org",
  osrmTimeoutMs: Number(process.env.OSRM_TIMEOUT_MS) || 5000,
  simPuntos: Math.min(500, Math.max(2, Math.trunc(Number(process.env.SIM_POINTS)) || 150)),
  validateResponses: process.env.VALIDATE_RESPONSES
    ? process.env.VALIDATE_RESPONSES === "true"
    : !isProd,
};