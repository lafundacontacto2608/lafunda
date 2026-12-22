/* POST /api/estado
   {codigo: 'LF-XXXX-XXXX-XXXX'} → {premium: false} | {premium: true, plan, hasta, baja, desistir_hasta?}
   {sesion: 'cs_...'} (al volver de pagar, solo las 24 h siguientes) → lo mismo y además {codigo}, o {pendiente: true}
   si el aviso de Stripe aún no ha llegado (la app vuelve a preguntar unos segundos). Un código inventado o acabado
   contesta lo mismo: {premium: false}. No escribe nada; de paso, borra lo caducado. */
import { leerPeticion, json, configurado, ahora, fechaMadrid, esPremium, plazoDesistir, limpiar, RE_COD, RE_SES, DIA, apagado, respApagado } from '../_premium/lib.js';
import { porConexion, topeVar } from '../_lib/cuenta.js';

export async function onRequest({ request, env, waitUntil }) {
  if (apagado(env)) return respApagado(); // PREMIUM_ON: lo primero, antes de leer nada
  const { datos, error } = await leerPeticion(request, env); if (error) return error;
  if (!configurado(env)) return json({ error: 'sin_configurar' }, 503);
  if (!env.CUENTA_SAL || String(env.CUENTA_SAL).length < 32) return json({ error: 'sin_configurar' }, 503);
  // B11 (auditoría 21/12): límite por conexión, como en /api/pagar
  if (!(await porConexion(env, request, 'estado', topeVar(env.ESTADO_HORA, 60), topeVar(env.ESTADO_DIA, 300)))) return json({ error: 'limite' }, 429);
  const t = ahora(), hoy = fechaMadrid(t);
  let lic = null, conCodigo = false;
  if (typeof datos.sesion === 'string') {
    if (!RE_SES.test(datos.sesion)) return json({ error: 'sesion' }, 400);
    lic = await env.DB.prepare('SELECT * FROM licencias WHERE sesion = ?1').bind(datos.sesion).first();
    if (!lic) return json({ pendiente: true });
    if (t - lic.alta > DIA) return json({ error: 'sesion_caducada' }, 410);
    conCodigo = true;
  } else if (typeof datos.codigo === 'string') {
    const cod = datos.codigo.trim().toUpperCase();
    if (!RE_COD.test(cod)) return json({ error: 'codigo' }, 400);
    lic = await env.DB.prepare('SELECT * FROM licencias WHERE codigo = ?1').bind(cod).first();
  } else return json({ error: 'falta' }, 400);

  waitUntil(limpiar(env.DB, t).catch(() => {}));
  if (!esPremium(lic, hoy)) return json({ premium: false });
  const r = { premium: true, plan: lic.plan, hasta: lic.hasta, baja: lic.estado === 'de baja' };
  const tope = plazoDesistir(lic);
  if (hoy <= tope) r.desistir_hasta = tope; // la app enseña «Desistir» solo hasta ese día
  if (conCodigo) r.codigo = lic.codigo;
  return json(r);
}
