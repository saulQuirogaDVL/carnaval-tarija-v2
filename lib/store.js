// Almacenamiento: Upstash Redis en Vercel; en tu computadora (sin variables) usa memoria.
import { Redis } from "@upstash/redis";

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

export const usingMemory = !(url && token);

function memoryStore() {
  const db = new Map();
  const h = (k) => { if (!db.has(k)) db.set(k, new Map()); return db.get(k); };
  return {
    async hgetall(k) { return Object.fromEntries(h(k)); },
    async hget(k, f) { return h(k).get(f) ?? null; },
    async hset(k, obj) { for (const [f, v] of Object.entries(obj)) h(k).set(f, String(v)); },
    async hdel(k, ...fs) { for (const f of fs) h(k).delete(f); },
    async setnx(k, v) { if (db.has("s:" + k)) return 0; db.set("s:" + k, v); return 1; },
  };
}

function redisStore() {
  const r = new Redis({ url, token, automaticDeserialization: false });
  return {
    async hgetall(k) { return (await r.hgetall(k)) || {}; },
    async hget(k, f) { return r.hget(k, f); },
    async hset(k, obj) { if (Object.keys(obj).length) await r.hset(k, obj); },
    async hdel(k, ...fs) { if (fs.length) await r.hdel(k, ...fs); },
    async setnx(k, v) { return r.setnx(k, v); },
  };
}

export const store = usingMemory ? memoryStore() : redisStore();

// Lee un valor guardado como JSON, sea texto u objeto.
export function parse(v) {
  if (v == null) return null;
  if (typeof v === "object") return v;
  try { return JSON.parse(v); } catch { return null; }
}
