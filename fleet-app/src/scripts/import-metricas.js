import "dotenv/config";
import { readFileSync } from "node:fs";
import { MongoClient } from "mongodb";

const ruta = process.argv[2] || "metricas.json";
const raw = JSON.parse(readFileSync(ruta, "utf8"));

// {"$date": "..."} -> Date
const docs = raw.map(d => ({ ...d, updated_at: new Date(d.updated_at.$date) }));
const runTs = docs[0].updated_at;

const client = new MongoClient(process.env.MONGO_URI);
try {
  const col = client.db(process.env.MONGO_DB).collection("metricas_zona_hora");
  await col.createIndex({ zone_id: 1, hour: 1 });

  const ops = docs.map(d => ({
    updateOne: {
      filter: { zone_id: d.zone_id, hour: d.hour },
      update: { $set: d, $unset: { _test: "" } },
      upsert: true,
    },
  }));
  for (let i = 0; i < ops.length; i += 1000) {
    await col.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  }

  // Snapshot completo: borra lo no actualizado en esta corrida (incluye los _test)
  const del = await col.deleteMany({ updated_at: { $lt: runTs } });
  console.log(`Upsert: ${ops.length} | obsoletos borrados: ${del.deletedCount}`);
  console.log("Total en colección:", await col.countDocuments());
} finally {
  await client.close();
}