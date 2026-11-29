import "dotenv/config";
import { MongoClient } from "mongodb";

const client = new MongoClient(process.env.MONGO_URI);
const now = new Date();
const docs = [
  { zone_id: 161, hour: 8,  trips: 1200, avg_duration_min: 18.5, avg_speed_kmh: 14.2, slow_pct: 31.0, cluster: "alta" },
  { zone_id: 161, hour: 14, trips: 900,  avg_duration_min: 14.0, avg_speed_kmh: 19.8, slow_pct: 18.0, cluster: "media" },
  { zone_id: 132, hour: 8,  trips: 700,  avg_duration_min: 32.0, avg_speed_kmh: 28.4, slow_pct: 9.0,  cluster: "baja" },
].map(d => ({ ...d, updated_at: now, _test: true }));

try {
  const col = client.db(process.env.MONGO_DB).collection("metricas_zona_hora");
  await col.createIndex({ zone_id: 1, hour: 1 });
  await col.deleteMany({ _test: true });
  console.log(await col.insertMany(docs));
} finally {
  await client.close();
}