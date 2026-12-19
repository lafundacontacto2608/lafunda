// POST /api/salir · { todos }
import { entrada, error, resp, sesion, cookieFuera, otroMetodo } from '../_lib/cuenta.js';
export const onRequest = otroMetodo('POST'); // cualquier otro método: 405 (o 404 apagada)
export async function onRequestPost(ctx) {
  const { env, request } = ctx;
  const e = await entrada(ctx); if (e.fallo) return e.fallo;
  const s = await sesion(env, request);
  if (s) {
    if (e.datos.todos === true) await env.DB.prepare('DELETE FROM sesiones WHERE usuario = ?1').bind(s.usuario).run();
    else await env.DB.prepare('DELETE FROM sesiones WHERE huella = ?1').bind(s.huella).run();
  }
  return resp(200, { ok: true }, { 'Set-Cookie': cookieFuera });
}
