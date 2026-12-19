// POST /api/casillas · { correos, anuncios, texto }
import { entrada, error, resp, sesion, ahora, otroMetodo } from '../_lib/cuenta.js';
export const onRequest = otroMetodo('POST'); // cualquier otro método: 405 (o 404 apagada)
export async function onRequestPost(ctx) {
  const { env, request } = ctx;
  const e = await entrada(ctx); if (e.fallo) return e.fallo;
  const s = await sesion(env, request); if (!s) return error(401, 'sesion');
  const d = e.datos;
  await env.DB.prepare('UPDATE usuarios SET casilla_correos = ?2, casilla_anuncios = ?3, casillas_el = ?4, casillas_texto = ?5 WHERE id = ?1')
    .bind(s.usuario, d.correos === true ? 1 : 0, d.anuncios === true ? 1 : 0, ahora(), String(d.texto || '').slice(0, 20)).run();
  return resp(200, { ok: true, correos: d.correos === true, anuncios: d.anuncios === true });
}
