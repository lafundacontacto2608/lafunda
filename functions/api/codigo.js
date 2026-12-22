// POST /api/codigo · { correo, edad14: true, correos, anuncios, texto }
import { entrada, error, resp, correoValido, limite, ipHuella, VENTANAS, codigo6, hmac, ahora, mandarCodigo, limpiar, otroMetodo, topeVar } from '../_lib/cuenta.js';
export const onRequest = otroMetodo('POST'); // cualquier otro método: 405 (o 404 apagada)
export async function onRequestPost(ctx) {
  const { env, request } = ctx;
  const e = await entrada(ctx); if (e.fallo) return e.fallo;
  const d = e.datos, correo = correoValido(d.correo);
  if (!correo) return error(400, 'correo');
  if (d.edad14 !== true) return error(400, 'edad');
  const ip = await ipHuella(env, request);
  // M4 (auditoría 21/12): una sola conexión no gasta los códigos del día ni el cupo de Brevo: 5 por hora y 15 por día
  if (!(await limite(env, 'ip:' + ip, VENTANAS.HORA, topeVar(env.CODIGO_IP_HORA, 5))) || !(await limite(env, 'ip:' + ip, VENTANAS.DIA, topeVar(env.CODIGO_IP_DIA, 15)))) return error(429, 'limite');
  if (!(await limite(env, 'c:' + correo, VENTANAS.MIN, 1))) return error(429, 'espera');
  if (!(await limite(env, 'c:' + correo, VENTANAS.HORA, 5))) return error(429, 'limite');
  if (!(await limite(env, 'total', VENTANAS.DIA, +(env.CODIGOS_DIA || 250)))) return error(429, 'limite_dia');
  const cod = codigo6(), n = ahora();
  const casillas = JSON.stringify({ correos: d.correos === true, anuncios: d.anuncios === true, texto: String(d.texto || '').slice(0, 20), edad14_el: n });
  await env.DB.prepare('INSERT INTO codigos (correo, huella, caduca, intentos, creado, casillas) VALUES (?1, ?2, ?3, 0, ?4, ?5) ON CONFLICT(correo) DO UPDATE SET huella = ?2, caduca = ?3, intentos = 0, creado = ?4, casillas = ?5')
    .bind(correo, await hmac(env.CUENTA_SAL, 'cod:' + correo + ':' + cod), n + 600, n, casillas).run();
  if (!(await mandarCodigo(env, correo, cod))) {
    await env.DB.prepare('DELETE FROM codigos WHERE correo = ?1').bind(correo).run();
    return error(502, 'envio');
  }
  ctx.waitUntil(limpiar(env).catch(() => {}));
  return resp(200, { ok: true }); // igual exista o no la cuenta
}
