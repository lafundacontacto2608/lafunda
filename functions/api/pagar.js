/* POST /api/pagar {plan: 'mensual'|'anual', mayor18: true, texto: '<versión del texto aceptado>'}
   → {url, fundador}: la app abre url (Stripe Checkout). Precio: anual 39 €; mensual 2,99 € si queda plaza de fundador
   (contador + reservas vivas < 100, contado y reservado en una sola orden SQL) y si no 4,99 €. No guarda datos personales:
   solo una reserva al azar de 1 hora cuando es de fundador (el pago caduca a los 55 minutos: 5 de margen para el aviso de Stripe).
   Contra abusos (app-pagarlimite-20261218): 5 pagos por hora y 20 por día por conexión (429 «limite»), contados en la tabla
   «limites» con la huella de la conexión de «Mi cuenta» (HMAC con CUENTA_SAL y sal diaria: la IP no se guarda), y como mucho
   20 reservas de fundador vivas a la vez: si quedan plazas pero ya hay 20 pagos de fundador abiertos, 429 «ocupado» (prueba en
   unos minutos). Así nadie puede apartar las 100 plazas llamando muchas veces. PAGAR_HORA, PAGAR_DIA y RESERVAS_MAX los cambian. */
import { leerPeticion, json, stripe, configurado, origenDe, nuevoId, ahora, RE_TXT, PLAZAS_FUNDADOR, apagado, respApagado } from '../_premium/lib.js';
import { limite, ipHuella, VENTANAS } from '../_lib/cuenta.js';

const RESERVA = 3600, PAGO = 3300; // la plaza se aparta 1 hora; el pago en Stripe caduca a los 55 minutos
const tope = (v, def) => { const n = parseInt(v, 10); return n > 0 ? n : def; };

export async function onRequest({ request, env }) {
  if (apagado(env)) return respApagado(); // PREMIUM_ON: lo primero, antes de leer nada
  const { datos, error } = await leerPeticion(request, env); if (error) return error;
  if (!configurado(env) || !env.CUENTA_SAL || String(env.CUENTA_SAL).length < 32) return json({ error: 'sin_configurar' }, 503);
  const { plan, mayor18, texto } = datos;
  if (plan !== 'mensual' && plan !== 'anual') return json({ error: 'plan' }, 400);
  if (mayor18 !== true) return json({ error: 'edad' }, 400);
  if (typeof texto !== 'string' || !RE_TXT.test(texto)) return json({ error: 'texto' }, 400);

  // límite por conexión (después de comprobar la petición: lo mal formado no gasta intentos)
  const con = 'pagar:' + (await ipHuella(env, request));
  if (!(await limite(env, con, VENTANAS.HORA, tope(env.PAGAR_HORA, 5))) || !(await limite(env, con, VENTANAS.DIA, tope(env.PAGAR_DIA, 20))))
    return json({ error: 'limite' }, 429);

  const t = ahora();
  let precio = plan === 'anual' ? env.PRECIO_ANUAL : env.PRECIO_MENSUAL, fundador = false, reserva = null;
  if (plan === 'mensual') {
    reserva = nuevoId();
    const r = await env.DB.prepare(
      'INSERT INTO reservas (id, caduca) SELECT ?1, ?2 WHERE (SELECT fundadores FROM contador WHERE id = 1) + (SELECT COUNT(*) FROM reservas WHERE caduca >= ?3) < ?4'
      + ' AND (SELECT COUNT(*) FROM reservas WHERE caduca >= ?3) < ?5'
    ).bind(reserva, t + RESERVA, t, PLAZAS_FUNDADOR, tope(env.RESERVAS_MAX, 20)).run();
    if (r.meta && r.meta.changes === 1) { fundador = true; precio = env.PRECIO_FUNDADOR; }
    else {
      reserva = null;
      const q = await env.DB.prepare('SELECT (SELECT fundadores FROM contador WHERE id = 1) + (SELECT COUNT(*) FROM reservas WHERE caduca >= ?1) AS n').bind(t).first();
      if (q && q.n < PLAZAS_FUNDADOR) return json({ error: 'ocupado' }, 429); // quedan plazas, pero hay demasiados pagos de fundador abiertos
    }
  }
  const planFinal = fundador ? 'fundador' : plan, origen = origenDe(env);
  try {
    const s = await stripe(env, 'POST', '/v1/checkout/sessions', {
      mode: 'subscription',
      locale: 'es',
      line_items: [{ price: precio, quantity: 1 }],
      success_url: `${origen}/#premium/ok/{CHECKOUT_SESSION_ID}`,
      cancel_url: `${origen}/#premium/cancelado`,
      expires_at: t + PAGO, // el pago caduca a los 55 minutos; la reserva, a la hora
      metadata: { plan: planFinal, texto, mayor18: 'si', reserva: reserva || '' },
      subscription_data: { metadata: { plan: planFinal } },
    }, reserva ? 'pagar-' + reserva : undefined);
    return json({ url: s.url, fundador });
  } catch (e) {
    if (reserva) await env.DB.prepare('DELETE FROM reservas WHERE id = ?1').bind(reserva).run();
    return json({ error: 'pasarela' }, 502);
  }
}
