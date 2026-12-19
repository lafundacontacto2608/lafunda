// POST /api/borrar · { confirmar: "BORRAR" } — lo borra todo al momento.
import { entrada, error, resp, sesion, cookieFuera, otroMetodo } from '../_lib/cuenta.js';
export const onRequest = otroMetodo('POST'); // cualquier otro método: 405 (o 404 apagada)
export async function onRequestPost(ctx) {
  const { env, request } = ctx;
  const e = await entrada(ctx); if (e.fallo) return e.fallo;
  if (e.datos.confirmar !== 'BORRAR') return error(400, 'confirmar');
  const s = await sesion(env, request); if (!s) return error(401, 'sesion');
  const u = await env.DB.prepare('SELECT correo FROM usuarios WHERE id = ?1').bind(s.usuario).first();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM datos WHERE usuario = ?1').bind(s.usuario),
    env.DB.prepare('DELETE FROM sesiones WHERE usuario = ?1').bind(s.usuario),
    env.DB.prepare('DELETE FROM codigos WHERE correo = ?1').bind(u ? u.correo : ''),
    env.DB.prepare('DELETE FROM usuarios WHERE id = ?1').bind(s.usuario),
  ]);
  return resp(200, { ok: true }, { 'Set-Cookie': cookieFuera });
}
