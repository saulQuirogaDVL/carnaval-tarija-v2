// API única del buzón: cuentas, ideas, votos, comentarios, voto de casa y moderación.
import crypto from "node:crypto";
import { put, del } from "@vercel/blob";
import { store, parse, usingMemory } from "../lib/store.js";

// Vercel conecta Blob con BLOB_STORE_ID (credenciales automáticas) o con BLOB_READ_WRITE_TOKEN.
const hasBlob = !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
// Guarda una foto (data URL ya reducida en el navegador). En local sin Blob, se queda como data URL.
async function saveImage(dataUrl, ideaId) {
  if (!dataUrl) return "";
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!m) throw new Fail("La foto no tiene un formato válido.");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 1.5 * 1024 * 1024) throw new Fail("La foto pesa demasiado; prueba con otra.");
  if (!hasBlob) {
    if (isProd) throw new Fail("Para subir fotos falta conectar Vercel Blob al proyecto.");
    return String(dataUrl);
  }
  const ext = m[1] === "jpeg" ? "jpg" : m[1];
  const r = await put(`ideas/${ideaId}.${ext}`, buf, { access: "public", contentType: "image/" + m[1], addRandomSuffix: true });
  return r.url;
}
async function dropImage(url) {
  if (hasBlob && typeof url === "string" && url.startsWith("https://")) { try { await del(url); } catch (e) { console.error(e); } }
}

const HOMES = ["duplex", "amplia", "esquina"];
const LIMITS = { ideasPerUser: 20, commentsPerUser: 100, totalIdeas: 300 };
const isProd = !!process.env.VERCEL;
const SECRET = process.env.SESSION_SECRET || (isProd ? "" : "solo-para-pruebas-locales");

// ADMINS="admin:tarija2027" o varios: "admin:clave1,admin2:clave2"
let adminsCache = null, adminsRaw = null;
function admins() {
  const raw = String(process.env.ADMINS || "");
  if (raw !== adminsRaw) {
    adminsRaw = raw;
    adminsCache = new Map(raw.split(",").map((s) => s.trim()).filter(Boolean)
      .map((p) => { const i = p.indexOf(":"); return [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1)]; })
      .filter(([u, pw]) => u && pw));
  }
  return adminsCache;
}

const SEEDS = [
  ["Paseo por la Represa San Jacinto", "Un lago grande a unos 7 km de la ciudad, con paseos en bote y comedores de pescado. Buen plan para el domingo temprano o el lunes antes del bus."],
  ["Museo Paleontológico", "En pleno centro: fósiles de mamíferos gigantes como perezosos y armadillos. Plan corto por si llueve."],
  ["Casa Dorada y Castillo Azul", "Dos mansiones de fines del siglo XIX de la familia Navajas, a pocas cuadras de la plaza. Se ven en una caminata de una hora."],
  ["Atardecer en la Loma de San Juan", "Mirador con vista de toda la ciudad, cerca del centro. Ideal para fotos de grupo antes de la parrillada."],
  ["Disfrazarnos en grupo para el corso", "Comprar sombreros, ponchos o un disfraz temático igual para todos y salir así al Gran Corso."],
  ["Chorros de Marquiri", "Caídas de agua y pozas en la zona de San Lorenzo; más lejos que Coimata, para quienes quieran más naturaleza."],
  ["Peña folklórica chapaca", "Una noche de música en vivo con erke y caja, vino y comida típica, antes del boliche o en lugar de él."],
  ["Empanadas blanqueadas en San Roque", "Desayuno dulce y típico junto a la iglesia de San Roque, la más famosa de Tarija."],
  ["Bodega Aranjuez en la ciudad", "Bodega grande dentro de Tarija; alternativa si el sábado no alcanza el tiempo para ir al Valle."],
];

// ---------- utilidades ----------
const b64 = (s) => Buffer.from(s).toString("base64url");
const sign = (s) => crypto.createHmac("sha256", SECRET).update(s).digest("base64url");
const id = () => Date.now().toString(36) + crypto.randomBytes(4).toString("hex");
const clean = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const nameKey = (n) => clean(n, 24).toLowerCase();
const hashPass = (pass, salt) => crypto.scryptSync(String(pass), salt, 32).toString("hex");
function sameText(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
class Fail extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }

function makeToken(u, role) {
  const body = b64(JSON.stringify({ u, r: role, e: Date.now() + 30 * 864e5 }));
  return body + "." + sign(body);
}
function readToken(req) {
  const m = /(?:^|;\s*)sesion=([^;]+)/.exec(req.headers.cookie || "");
  if (!m) return null;
  const [body, sig] = m[1].split(".");
  if (!body || !sig || !sameText(sign(body), sig)) return null;
  try { const t = JSON.parse(Buffer.from(body, "base64url").toString()); return t.e > Date.now() ? t : null; } catch { return null; }
}
function setCookie(res, token) {
  const parts = [`sesion=${token || ""}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${token ? 30 * 86400 : 0}`];
  if (isProd) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

async function seed() {
  if (!(await store.setnx("sembrado", "1"))) return;
  const obj = {};
  SEEDS.forEach(([ti, de], i) => { const k = "s" + (i + 1); obj[k] = JSON.stringify({ id: k, by: "plan", ti, de, ts: 1796528000000 + i }); });
  await store.hset("ideas", obj);
}

async function whoAmI(req) {
  const t = readToken(req);
  if (!t) return null;
  if (t.r === "admin") return admins().has(t.u) ? { key: t.u, name: t.u, role: "admin" } : null;
  const u = parse(await store.hget("users", t.u));
  if (!u || u.banned) return null;
  return { key: t.u, name: u.name, role: "user" };
}

// ---------- estado que ve la página ----------
async function buildState(me) {
  const [ideasH, comH, votesH, hvH, usersH, cvH] = await Promise.all(
    ["ideas", "comments", "votes", "hvotes", "users", "cvotes"].map((k) => store.hgetall(k))
  );
  const users = {};
  for (const [k, v] of Object.entries(usersH)) { const u = parse(v); if (u) users[k] = u; }
  const active = (k) => users[k] && !users[k].banned;
  const label = (k) => (k === "plan" ? "Sugerida en el plan" : users[k]?.name || "Alguien del grupo");

  const up = {}, down = {}, mine = {}, people = new Set();
  for (const [f, v] of Object.entries(votesH)) {
    const [ideaId, uk] = f.split("|");
    if (!active(uk)) continue;
    people.add(uk);
    if (String(v) === "1") up[ideaId] = (up[ideaId] || 0) + 1;
    else if (String(v) === "-1") down[ideaId] = (down[ideaId] || 0) + 1;
    if (me && uk === me.key) mine[ideaId] = Number(v);
  }
  const cUp = {}, cMine = {};
  for (const f of Object.keys(cvH)) {
    const [cid, uk] = f.split("|");
    if (!active(uk)) continue;
    people.add(uk); cUp[cid] = (cUp[cid] || 0) + 1;
    if (me && uk === me.key) cMine[cid] = 1;
  }
  const comments = {};
  for (const v of Object.values(comH)) {
    const c = parse(v); if (!c) continue;
    if (c.by !== "plan") people.add(c.by);
    (comments[c.idea] = comments[c.idea] || []).push({ id: c.id, t: c.t, by: label(c.by), mine: !!me && c.by === me.key, ts: c.ts, up: cUp[c.id] || 0, myVote: cMine[c.id] || 0 });
  }
  const ideas = [];
  for (const v of Object.values(ideasH)) {
    const it = parse(v); if (!it) continue;
    if (it.by !== "plan") people.add(it.by);
    ideas.push({
      id: it.id, ti: it.ti, de: it.de || "", img: it.img || "", by: label(it.by), mine: !!me && it.by === me.key, ts: it.ts,
      up: up[it.id] || 0, down: down[it.id] || 0, myVote: mine[it.id] || 0,
      comments: (comments[it.id] || []).sort((a, b) => a.ts - b.ts),
    });
  }
  ideas.sort((a, b) => b.up - a.up || a.ts - b.ts);
  const counts = {}; let myHome = null;
  for (const [uk, h] of Object.entries(hvH)) {
    if (!active(uk) || !HOMES.includes(h)) continue;
    people.add(uk); counts[h] = (counts[h] || 0) + 1;
    if (me && uk === me.key) myHome = h;
  }
  const state = {
    me: me ? { name: me.name, role: me.role } : null,
    ideas, homes: { counts, mine: myHome },
    stats: { people: [...people].filter(active).length },
    adminConfigured: admins().size > 0,
  };
  if (me?.role === "admin") {
    const nIdeas = {}, nCom = {};
    for (const v of Object.values(ideasH)) { const i = parse(v); if (i) nIdeas[i.by] = (nIdeas[i.by] || 0) + 1; }
    for (const v of Object.values(comH)) { const c = parse(v); if (c) nCom[c.by] = (nCom[c.by] || 0) + 1; }
    state.users = Object.entries(users).map(([k, u]) => ({ key: k, name: u.name, banned: !!u.banned, created: u.created, ideas: nIdeas[k] || 0, comments: nCom[k] || 0 }))
      .sort((a, b) => a.created - b.created);
  }
  return state;
}

// ---------- borrar en cascada ----------
async function deleteComments(ids) {
  if (!ids.length) return;
  const set = new Set(ids), cvH = await store.hgetall("cvotes");
  await store.hdel("comments", ...ids);
  await store.hdel("cvotes", ...Object.keys(cvH).filter((f) => set.has(f.split("|")[0])));
}
async function deleteIdea(ideaId) {
  const [comH, votesH, cur] = await Promise.all([store.hgetall("comments"), store.hgetall("votes"), store.hget("ideas", ideaId)]);
  await dropImage(parse(cur)?.img);
  await store.hdel("ideas", ideaId);
  await deleteComments(Object.entries(comH).filter(([, v]) => parse(v)?.idea === ideaId).map(([f]) => f));
  await store.hdel("votes", ...Object.keys(votesH).filter((f) => f.startsWith(ideaId + "|")));
}
async function removeUser(uk) {
  const [ideasH, comH, votesH] = await Promise.all(["ideas", "comments", "votes"].map((k) => store.hgetall(k)));
  for (const [f, v] of Object.entries(ideasH)) if (parse(v)?.by === uk) await deleteIdea(f);
  await deleteComments(Object.entries(comH).filter(([, v]) => parse(v)?.by === uk).map(([f]) => f));
  await store.hdel("votes", ...Object.keys(votesH).filter((f) => f.endsWith("|" + uk)));
  const cvH = await store.hgetall("cvotes");
  await store.hdel("cvotes", ...Object.keys(cvH).filter((f) => f.endsWith("|" + uk)));
  await store.hdel("hvotes", uk);
  await store.hdel("users", uk);
}

// ---------- acciones ----------
async function act(req, res, me, b) {
  const needUser = () => { if (!me) throw new Fail("Inicia sesión para participar.", 401); if (me.role !== "user") throw new Fail("Las cuentas admin solo moderan: no votan ni proponen.", 403); };
  const needAdmin = () => { if (me?.role !== "admin") throw new Fail("Solo el admin puede hacer esto.", 403); };

  switch (b.action) {
    case "register": {
      const name = clean(b.name, 24), key = nameKey(name), pass = String(b.pass || "");
      if (!/^[\p{L}\p{N} ._-]{2,24}$/u.test(name)) throw new Fail("El apodo debe tener de 2 a 24 letras o números.");
      if (pass.length < 4 || pass.length > 64) throw new Fail("La clave debe tener al menos 4 caracteres.");
      if (admins().has(key) || key === "plan") throw new Fail("Ese apodo está reservado.");
      if (await store.hget("users", key)) throw new Fail("Ese apodo ya existe; elige otro o entra con tu clave.");
      const salt = crypto.randomBytes(12).toString("hex");
      await store.hset("users", { [key]: JSON.stringify({ name, salt, hash: hashPass(pass, salt), created: Date.now(), banned: false }) });
      setCookie(res, makeToken(key, "user"));
      return { key, name, role: "user" };
    }
    case "login": {
      const key = nameKey(b.name), pass = String(b.pass || "");
      if (admins().has(key)) {
        if (!sameText(admins().get(key), pass)) throw new Fail("Apodo o clave incorrectos.", 401);
        setCookie(res, makeToken(key, "admin"));
        return { key, name: key, role: "admin" };
      }
      const u = parse(await store.hget("users", key));
      if (!u || !sameText(hashPass(pass, u.salt), u.hash)) throw new Fail("Apodo o clave incorrectos.", 401);
      if (u.banned) throw new Fail("Esta cuenta fue suspendida por el admin.", 403);
      setCookie(res, makeToken(key, "user"));
      return { key, name: u.name, role: "user" };
    }
    case "logout": setCookie(res, ""); return null;

    case "idea.add": {
      needUser();
      const ti = clean(b.ti, 80), de = clean(b.de, 300);
      if (!ti) throw new Fail("La idea necesita un título.");
      const all = Object.values(await store.hgetall("ideas")).map(parse).filter(Boolean);
      if (all.length >= LIMITS.totalIdeas) throw new Fail("El buzón está lleno.");
      if (all.filter((i) => i.by === me.key).length >= LIMITS.ideasPerUser) throw new Fail("Máximo 20 ideas por persona.");
      const k = id();
      const img = await saveImage(b.img, k);
      await store.hset("ideas", { [k]: JSON.stringify({ id: k, by: me.key, ti, de, img, ts: Date.now() }) });
      return me;
    }
    case "idea.del": {
      const it = parse(await store.hget("ideas", String(b.id)));
      if (!it) return me;
      if (!(me?.role === "admin" || (me?.role === "user" && it.by === me.key))) throw new Fail("Solo puedes quitar tus propias ideas.", 403);
      await deleteIdea(it.id); return me;
    }
    case "vote": {
      needUser();
      const ideaId = String(b.id), v = Number(b.value);
      if (!(await store.hget("ideas", ideaId))) throw new Fail("Esa idea ya no existe.");
      const f = ideaId + "|" + me.key, prev = Number((await store.hget("votes", f)) || 0);
      const want = v === 1 || v === -1 ? v : 0;
      if (prev === want) throw new Fail(want ? "Ya habías votado esta idea (quizás desde otro dispositivo). Te muestro tu voto actual." : "Ese voto ya estaba quitado. Te muestro tu voto actual.", 409);
      if (want) await store.hset("votes", { [f]: String(want) }); else await store.hdel("votes", f);
      return me;
    }
    case "comment.add": {
      needUser();
      const t = clean(b.t, 240), ideaId = String(b.id);
      if (!t) throw new Fail("El comentario está vacío.");
      if (!(await store.hget("ideas", ideaId))) throw new Fail("Esa idea ya no existe.");
      const mineN = Object.values(await store.hgetall("comments")).map(parse).filter((c) => c?.by === me.key).length;
      if (mineN >= LIMITS.commentsPerUser) throw new Fail("Llegaste al máximo de comentarios.");
      const k = id();
      await store.hset("comments", { [k]: JSON.stringify({ id: k, idea: ideaId, by: me.key, t, ts: Date.now() }) });
      return me;
    }
    case "comment.del": {
      const c = parse(await store.hget("comments", String(b.id)));
      if (!c) return me;
      if (!(me?.role === "admin" || (me?.role === "user" && c.by === me.key))) throw new Fail("Solo puedes quitar tus propios comentarios.", 403);
      await deleteComments([c.id]); return me;
    }
    case "comment.vote": {
      needUser();
      const c = parse(await store.hget("comments", String(b.id)));
      if (!c) throw new Fail("Ese comentario ya no existe.");
      const f = c.id + "|" + me.key, prev = !!(await store.hget("cvotes", f)), want = Number(b.value) === 1;
      if (prev === want) throw new Fail(want ? "Ya te gustaba este comentario (quizás desde otro dispositivo)." : "Ese voto ya estaba quitado.", 409);
      if (want) await store.hset("cvotes", { [f]: "1" }); else await store.hdel("cvotes", f);
      return me;
    }
    case "home.vote": {
      needUser();
      const prev = (await store.hget("hvotes", me.key)) || null, want = b.home && HOMES.includes(b.home) ? b.home : null;
      if (prev === want) throw new Fail(want ? "Ya habías votado por esta casa (quizás desde otro dispositivo). Te muestro tu voto actual." : "No tenías voto de casa. Te muestro el estado actual.", 409);
      if (want) await store.hset("hvotes", { [me.key]: want }); else await store.hdel("hvotes", me.key);
      return me;
    }
    case "admin.ban": {
      needAdmin();
      const k = String(b.user), u = parse(await store.hget("users", k));
      if (!u) throw new Fail("Ese usuario no existe.");
      u.banned = !!b.banned;
      await store.hset("users", { [k]: JSON.stringify(u) });
      return me;
    }
    case "admin.remove": {
      needAdmin();
      await removeUser(String(b.user)); return me;
    }
    default: throw new Fail("Acción desconocida.");
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  let me = null;
  try {
    if (isProd && usingMemory) throw new Fail("Falta conectar la base de datos Upstash Redis al proyecto en Vercel.", 500);
    if (!SECRET) throw new Fail("Falta la variable SESSION_SECRET en Vercel.", 500);
    await seed();
    me = await whoAmI(req);
    if (req.method === "POST") {
      let b = req.body;
      if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      me = await act(req, res, me, b || {});
    } else if (req.method !== "GET") throw new Fail("Método no permitido.", 405);
    res.status(200).json({ state: await buildState(me) });
  } catch (e) {
    const code = e instanceof Fail ? e.code : 500;
    if (!(e instanceof Fail)) console.error(e);
    let state;
    if (code === 409 || code === 403) { try { state = await buildState(me); } catch {} }
    res.status(code).json({ error: e instanceof Fail ? e.message : "Algo falló en el servidor; intenta de nuevo.", state });
  }
}
