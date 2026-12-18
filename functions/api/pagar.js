/* POST /api/pagar {plan: 'mensual'|'anual', mayor18: true, texto: '<versión del texto aceptado>'}
   → {url, fundador}: la app abre url (Stripe Checkout). Precio: anual 39 €; mensual 2,99 € si queda plaza de fundador
   (contador + reservas vivas < 100, contado y reservado en una sola orden SQL) y si no 4,99 €. No guarda datos personales:
   solo una reserva al azar de 2 horas cuando es de fundador. */
import { leerPeticion, json, stripe, configurado, origenDe, nuevoId, ahora, RE_TXT, PLAZAS_FUNDADOR, apagado, respApagado } from '../_premium/lib.js';

export async function onRequest({ request, env }) {
  if (apagado(env)) return respApagado(); // PREMIUM_ON: lo primero, antes de leer nada
  const { datos, error } = await leerPeticion(request, env); if (error) return error;
  if (!configurado(env)) return json({ error: 'sin_configurar' }, 503);
  const { plan, mayor18, texto } = datos;
  if (plan !== 'mensual' && plan !== 'anual') return json({ error: 'plan' }, 400);
  if (mayor18 !== true) return json({ error: 'edad' }, 400);
  if (typeof texto !== 'string' || !RE_TXT.test(texto)) return json({ error: 'texto' }, 400);

  const t = ahora();
  let precio = plan === 'anual' ? env.PRECIO_ANUAL : env.PRECIO_MENSUAL, fundador = false, reserva = null;
  if (plan === 'mensual') {
    reserva = nuevoId();
    const r = await env.DB.prepare(
      'INSERT INTO reservas (id, caduca) SELECT ?1, ?2 WHERE (SELECT fundadores FROM contador WHERE id = 1) + (SELECT COUNT(*) FROM reservas WHERE caduca >= ?3) < ?4'
    ).bind(reserva, t + 2 * 3600, t, PLAZAS_FUNDADOR).run();
    if (r.meta && r.meta.changes === 1) { fundador = true; precio = env.PRECIO_FUNDADOR; } else reserva = null;
  }
  const planFinal = fundador ? 'fundador' : plan, origen = origenDe(env);
  try {
    const s = await stripe(env, 'POST', '/v1/checkout/sessions', {
      mode: 'subscription',
      locale: 'es',
      line_items: [{ price: precio, quantity: 1 }],
      success_url: `${origen}/#premium/ok/{CHECKOUT_SESSION_ID}`,
      cancel_url: `${origen}/#premium/cancelado`,
      expires_at: t + 3600, // el pago caduca a la hora; la reserva, a las 2 horas
      metadata: { plan: planFinal, texto, mayor18: 'si', reserva: reserva || '' },
      subscription_data: { metadata: { plan: planFinal } },
    }, reserva ? 'pagar-' + reserva : undefined);
    return json({ url: s.url, fundador });
  } catch (e) {
    if (reserva) await env.DB.prepare('DELETE FROM reservas WHERE id = ?1').bind(reserva).run();
    return json({ error: 'pasarela' }, 502);
  }
}
