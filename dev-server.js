// Servidor de prueba en tu computadora: `npm run dev` y abre http://localhost:3000
// Usa memoria (los datos se borran al cerrarlo). En Vercel no se usa este archivo.
import http from "node:http";
import { readFile } from "node:fs/promises";
import handler from "./api/app.js";

// Para probar en local: ADMINS="admin:tuclave" npm run dev  (si no, usa admin / prueba123)
if (!process.env.ADMINS) process.env.ADMINS = "admin:prueba123";
const PORT = Number(process.env.PORT) || 3000;

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/app") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
    req.query = Object.fromEntries(url.searchParams);
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (o) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
    return handler(req, res);
  }
  try {
    const html = await readFile(new URL("./public/index.html", import.meta.url));
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html);
  } catch { res.statusCode = 404; res.end("No encontrado"); }
}).listen(PORT, () => console.log(`Listo: http://localhost:${PORT}  (admin: ADMINS=${process.env.ADMINS})`));
