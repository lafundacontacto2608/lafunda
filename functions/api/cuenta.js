// GET /api/cuenta
import { entrada, error, resp, sesion, tapar, otroMetodo } from '../_lib/cuenta.js';
export const onRequest = otroMetodo('GET'); // cualquier otro método: 405 (o 404 apagada)
export async function onRequestGet(ctx) {
  const { env, request } = ctx;
  const e = await entrada(ctx, { cuerpo: false }); if (e.fallo) return e.fallo;
  const s = await sesion(env, request); if (!s) return error(401, 'sesion');
  const u = await env.DB.prepare('SELECT correo, alta, casilla_correos, casilla_anuncios FROM usuarios WHERE id = ?1').bind(s.usuario).first();
  if (!u) return error(401, 'sesion');
  const d = await env.DB.prepare('SELECT version, actualizado FROM datos WHERE usuario = ?1').bind(s.usuario).first();
  return resp(200, { ok: true, correo: tapar(u.correo), alta: u.alta, correos: !!u.casilla_correos, anuncios: !!u.casilla_anuncios, version: d ? d.version : 0, guardado: d ? d.actualizado : null });
}
