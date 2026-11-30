import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDb } from "../config/db.js";
import { requireRole } from "../middleware/auth.js";
import { ApiError } from "../middleware/errors.js";
import { prediccion } from "../services/index.js";
import * as simulador from "../services/simulador.js";
import { env } from "../config/env.js";

const router = Router();

// Estados a los que se puede pasar desde cada estado
const TRANSICIONES = {
  programado: ["en_ruta", "cancelado"],
  en_ruta: ["completado", "cancelado"],
  completado: [],
  cancelado: [],
};
const origenesPara = (nuevo) =>
  Object.entries(TRANSICIONES)
    .filter(([, destinos]) => destinos.includes(nuevo))
    .map(([desde]) => desde);
const iso = (d) => (d ? d.toISOString() : null);

const toDto = (d) => ({
  id: d._id.toString(),
  origin_zone: d.origin_zone,
  dest_zone: d.dest_zone,
  departure_time: d.departure_time.toISOString(),
  vehicle_id: d.vehicle_id,
  status: d.status,
  predicted_duration_min: d.predicted_duration_min ?? null,
  recommended_departure: d.recommended_departure
    ? d.recommended_departure.toISOString()
    : null,
  started_at: iso(d.started_at),
  completed_at: iso(d.completed_at),
  cancelled_at: iso(d.cancelled_at),
  created_by: d.created_by_username,
  created_at: d.created_at.toISOString(),
});

// GET /api/despachos  (ambos roles; el despachador solo ve los suyos)
router.get("/despachos", requireRole("despachador", "analista"), async (req, res, next) => {
  try {
    const { role, id } = req.session.user;
    const limit = Number(req.query.limit) || 20;
    const filter = role === "despachador" ? { created_by: new ObjectId(id) } : {};

    const docs = await getDb()
      .collection("despachos")
      .find(filter)
      .sort({ created_at: -1 })
      .limit(limit)
      .toArray();

    res.json(docs.map(toDto));
  } catch (err) {
    next(err);
  }
});

// POST /api/despachos  (solo despachador)
router.post("/despachos", requireRole("despachador"), async (req, res, next) => {
  try {
    const { origin_zone, dest_zone, departure_time, vehicle_id } = req.body;

    if (origin_zone === dest_zone) {
      throw new ApiError(400, "VALIDATION_ERROR", "El origen y el destino deben ser distintos");
    }

    const departure = new Date(departure_time);

    // ml-service: si falla (caído, timeout de 2 s, zona no soportada) ambos campos quedan en null
    const { predicted_duration_min, recommended_departure } = await prediccion.predecir({
      origin_zone,
      dest_zone,
      departure,
    });

    const doc = {
      origin_zone,
      dest_zone,
      departure_time: departure,
      vehicle_id,
      status: "programado",
      predicted_duration_min,
      recommended_departure,
      created_by: new ObjectId(req.session.user.id),
      created_by_username: req.session.user.username,
      created_at: new Date(),
    };

    const { insertedId } = await getDb().collection("despachos").insertOne(doc);
    res.status(201).json(toDto({ ...doc, _id: insertedId }));
  } catch (err) {
    next(err);
  }
});

// PATCH /api/despachos/:id/estado  (solo despachador, solo sus operaciones)
// programado -> en_ruta | cancelado ; en_ruta -> completado | cancelado
router.patch("/despachos/:id/estado", requireRole("despachador"), async (req, res, next) => {
  try {
    const { status } = req.body;
    const _id = new ObjectId(req.params.id);
    const propio = { _id, created_by: new ObjectId(req.session.user.id) };
    const col = getDb().collection("despachos");

    const set = { status };
    if (status === "en_ruta") set.started_at = new Date();
    if (status === "completado") set.completed_at = new Date();
    if (status === "cancelado") set.cancelled_at = new Date();

    // Una sola operación atómica: solo cambia si el estado actual permite la transición
    const updated = await col.findOneAndUpdate(
      { ...propio, status: { $in: origenesPara(status) } },
      { $set: set },
      { returnDocument: "after" }
    );

    if (!updated) {
      const actual = await col.findOne(propio, { projection: { status: 1 } });
      if (!actual) throw new ApiError(404, "NOT_FOUND", "Operación no encontrada");
      throw new ApiError(409, "INVALID_TRANSITION", `No se puede pasar de "${actual.status}" a "${status}"`);
    }

    if (status === "en_ruta") {
      const corriendo = await simulador.iniciar(updated);
      if (!corriendo) {
        // Sin geometría de zonas no hay ruta que simular: deja la operación como estaba
        await col.updateOne({ _id }, { $set: { status: "programado" }, $unset: { started_at: "" } });
        throw new ApiError(503, "SIMULATION_UNAVAILABLE", "No se pudo iniciar el seguimiento (¿zonas cargadas?)");
      }
    } else {
      simulador.detener(_id);
    }

    res.json(toDto(updated));
  } catch (err) {
    next(err);
  }
});

// GET /api/despachos/:id/ruta  (ambos roles; el despachador solo las suyas)
router.get("/despachos/:id/ruta", requireRole("despachador", "analista"), async (req, res, next) => {
  try {
    const _id = new ObjectId(req.params.id);
    const { role, id } = req.session.user;
    const filter = role === "despachador" ? { _id, created_by: new ObjectId(id) } : { _id };

    const despacho = await getDb().collection("despachos").findOne(filter);
    if (!despacho) throw new ApiError(404, "NOT_FOUND", "Operación no encontrada");

    const points = await getDb()
      .collection("posiciones")
      .find({ despacho_id: _id }, { projection: { _id: 0, seq: 1, lat: 1, lon: 1, ts: 1 } })
      .sort({ seq: 1 })
      .toArray();

    res.json({
      despacho: toDto(despacho),
      expected_points: env.simPuntos,
      points: points.map((p) => ({ seq: p.seq, lat: p.lat, lon: p.lon, ts: p.ts.toISOString() })),
    });
  } catch (err) {
    next(err);
  }
});

export default router;