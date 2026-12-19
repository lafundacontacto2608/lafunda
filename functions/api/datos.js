// GET /api/datos · PUT /api/datos { version, datos }
import { entrada, error, resp, sesion, ahora, otroMetodo } from '../_lib/cuenta.js';
export const onRequest = otroMetodo('GET, PUT'); // cualquier otro método: 405 (o 404 apagada)
const MAX = 256 * 1024;
export async function onRequestGet(ctx) {
  const { env, request } = ctx;
  const e = await entrada(ctx, { cuerpo: false }); if (e.fallo) return e.fallo;
  const s = await sesion(env, request); if (!s) return error(401, 'sesion');
  const d = await env.DB.prepare('SELECT json, version, actualizado FROM datos WHERE usuario = ?1').bind(s.usuario).first();
  if (!d) return resp(200, { ok: true, version: 0, datos: null, actualizado: null });
  return resp(200, { ok: true, version: d.version, datos: JSON.parse(d.json), actualizado: d.actualizado });
}
export async function onRequestPut(ctx) {
  const { env, request } = ctx;
  const e = await entrada(ctx); if (e.fallo) return e.fallo;
  const s = await sesion(env, request); if (!s) return error(401, 'sesion');
  const base = e.datos.version, datos = e.datos.datos;
  if (!Number.isInteger(base) || base < 0) return error(400, 'version');
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return error(400, 'datos');
  const json = JSON.stringify(datos), largo = new TextEncoder().encode(json).length;
  if (largo > MAX) return error(413, 'grande');
  const n = ahora();
  const r = base === 0
    ? await env.DB.prepare('INSERT INTO datos (usuario, json, version, actualizado, tamano) VALUES (?1, ?2, 1, ?3, ?4) ON CONFLICT(usuario) DO NOTHING').bind(s.usuario, json, n, largo).run()
    : await env.DB.prepare('UPDATE datos SET json = ?2, version = version + 1, actualizado = ?3, tamano = ?4 WHERE usuario = ?1 AND version = ?5').bind(s.usuario, json, n, largo, base).run();
  if (!r.meta || r.meta.changes !== 1) {
    const c = await env.DB.prepare('SELECT version, actualizado FROM datos WHERE usuario = ?1').bind(s.usuario).first();
    return error(409, 'version', { version: c ? c.version : 0, actualizado: c ? c.actualizado : null });
  }
  return resp(200, { ok: true, version: base + 1, actualizado: n });
}
