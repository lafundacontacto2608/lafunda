// POST /api/entrar · { correo, codigo }
import { entrada, error, resp, correoValido, limite, ipHuella, VENTANAS, hmac, igual, ahora, azar, crearSesion, cookieSesion, tapar, otroMetodo } from '../_lib/cuenta.js';
export const onRequest = otroMetodo('POST'); // cualquier otro método: 405 (o 404 apagada)
export async function onRequestPost(ctx) {
  const { env, request } = ctx;
  const e = await entrada(ctx); if (e.fallo) return e.fallo;
  const correo = correoValido(e.datos.correo), cod = String(e.datos.codigo || '');
  if (!correo || !/^\d{6}$/.test(cod)) return error(400, 'codigo');
  if (!(await limite(env, 'ent:' + (await ipHuella(env, request)), VENTANAS.HORA, 30))) return error(429, 'limite');
  const n = ahora();
  // M2 (auditoría 21/12): el intento se gasta ANTES de comparar y en una sola orden. Si llegan muchos a la vez, solo 5 pasan.
  const c = await env.DB.prepare('UPDATE codigos SET intentos = intentos + 1 WHERE correo = ?1 AND intentos < 5 RETURNING huella, caduca, intentos, casillas').bind(correo).first();
  if (!c) {
    const x = await env.DB.prepare('SELECT caduca FROM codigos WHERE correo = ?1').bind(correo).first();
    return error(400, !x || x.caduca < n ? 'caducado' : 'intentos');
  }
  if (c.caduca < n) return error(400, 'caducado');
  const huella = await hmac(env.CUENTA_SAL, 'cod:' + correo + ':' + cod);
  if (!igual(huella, c.huella)) return error(400, 'codigo', { quedan: Math.max(0, 5 - c.intentos) });
  // al acertar, el código se borra en una sola orden: si dos entradas buenas llegan a la vez, solo una crea sesión
  const g = await env.DB.prepare('DELETE FROM codigos WHERE correo = ?1 AND huella = ?2 RETURNING correo').bind(correo, c.huella).first();
  if (!g) return error(400, 'codigo', { quedan: 0 });
  let u = await env.DB.prepare('SELECT id FROM usuarios WHERE correo = ?1').bind(correo).first();
  let nueva = false;
  if (!u) {
    let k = {}; try { k = JSON.parse(c.casillas || '{}'); } catch {}
    const id = [...azar(16)].map(x => x.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare('INSERT INTO usuarios (id, correo, alta, ultimo_acceso, casilla_correos, casilla_anuncios, casillas_el, casillas_texto, edad14_el) VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?3, ?6, ?7)')
      .bind(id, correo, n, k.correos ? 1 : 0, k.anuncios ? 1 : 0, String(k.texto || ''), k.edad14_el || n).run();
    u = { id }; nueva = true;
  } else {
    await env.DB.prepare('UPDATE usuarios SET ultimo_acceso = ?2 WHERE id = ?1').bind(u.id, n).run();
  }
  const t = await crearSesion(env, request, u.id);
  return resp(200, { ok: true, nueva, correo: tapar(correo) }, { 'Set-Cookie': cookieSesion(t) });
}
