/* POST /api/desistir {codigo, confirmar: true}: desistimiento en 14 días desde el primer pago (Legal 28/11).
   1) apunta la petición con fecha y hora, 2) la licencia pasa a «desistida» y vuelve a gratis al momento,
   3) cancela la suscripción en Stripe y devuelve el importe completo de lo pagado, 4) acuse por correo: hueco.
   Contesta {ok, pedido_el, pedido_texto, reembolso, acuse} para que la app lo enseñe como justificante.
   Si Stripe falla, la petición queda apuntada con reembolso «revisar a mano» (Sergio devuelve desde Stripe). */
import { leerPeticion, json, stripe, configurado, ahora, fechaMadrid, horaMadrid, plazoDesistir, RE_COD, apagado, respApagado } from '../_premium/lib.js';
import { porConexion, topeVar } from '../_lib/cuenta.js';

const ACUSE = '[Correo: proveedor por decidir]';
/* Hueco del acuse automático. Cuando Sergio y Legal elijan proveedor: leer el correo del cliente a Stripe en este
   momento (GET /v1/customers/<cliente>), mandarlo con el proveedor y NO guardarlo en D1. Hoy no envía nada. */
async function enviarAcuse(/* env, lic, pedido */) { return 'pendiente: ' + ACUSE; }

export async function onRequest({ request, env }) {
  if (apagado(env)) return respApagado(); // PREMIUM_ON: lo primero, antes de leer nada
  const { datos, error } = await leerPeticion(request, env); if (error) return error;
  if (!configurado(env)) return json({ error: 'sin_configurar' }, 503);
  if (!env.CUENTA_SAL || String(env.CUENTA_SAL).length < 32) return json({ error: 'sin_configurar' }, 503);
  // B11 (auditoría 21/12): límite por conexión, como en /api/pagar
  if (!(await porConexion(env, request, 'desistir', topeVar(env.DESISTIR_HORA, 5), topeVar(env.DESISTIR_DIA, 20)))) return json({ error: 'limite' }, 429);
  const cod = typeof datos.codigo === 'string' ? datos.codigo.trim().toUpperCase() : '';
  if (!RE_COD.test(cod)) return json({ error: 'codigo' }, 400);
  if (datos.confirmar !== true) return json({ error: 'confirmar' }, 400);
  const db = env.DB;
  const lic = await db.prepare('SELECT * FROM licencias WHERE codigo = ?1').bind(cod).first();
  if (!lic) return json({ error: 'codigo' }, 404);
  const previo = await db.prepare('SELECT * FROM desistimientos WHERE codigo = ?1').bind(cod).first();
  if (lic.estado === 'desistida' && previo)
    return json({ ok: true, ya: true, pedido_el: previo.pedido_el, pedido_texto: horaMadrid(Date.parse(previo.pedido_el) / 1000), reembolso: previo.reembolso, acuse: previo.acuse });
  const t = ahora(), hoy = fechaMadrid(t), tope = plazoDesistir(lic);
  if (hoy > tope) return json({ error: 'plazo', plazo_hasta: tope }, 409);

  const pedido = new Date(t * 1000).toISOString();
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO desistimientos (codigo, pedido_el, reembolso, acuse) VALUES (?1, ?2, 'pendiente', ?3)").bind(cod, pedido, 'pendiente: ' + ACUSE),
    db.prepare("UPDATE licencias SET estado = 'desistida', desistido_el = ?1, hasta = ?1 WHERE codigo = ?2").bind(hoy, cod),
  ]);

  let reembolso = 'hecho';
  try {
    if (!lic.sub) throw new Error('sin_sub');
    const sub = encodeURIComponent(lic.sub);
    try { await stripe(env, 'DELETE', '/v1/subscriptions/' + sub, null, 'desistir-baja-' + lic.sub); }
    catch (e) { if (!(e.status === 404 || e.codigo === 'resource_missing')) throw e; } // ya estaba cancelada
    const fact = await stripe(env, 'GET', '/v1/invoices?subscription=' + sub + '&status=paid&limit=10');
    for (const f of (fact && fact.data) || []) {
      if (!f.amount_paid || !f.payment_intent) continue;
      const pi = typeof f.payment_intent === 'string' ? f.payment_intent : f.payment_intent.id;
      try {
        await stripe(env, 'POST', '/v1/refunds', { payment_intent: pi, reason: 'requested_by_customer', metadata: { motivo: 'desistimiento' } }, 'desistir-' + f.id);
      } catch (e) { if (e.codigo !== 'charge_already_refunded') throw e; }
    }
  } catch (e) { reembolso = 'revisar a mano'; }
  const acuse = await enviarAcuse(env, lic, pedido);
  await db.prepare('UPDATE desistimientos SET reembolso = ?1, acuse = ?2 WHERE codigo = ?3').bind(reembolso, acuse, cod).run();
  return json({ ok: true, pedido_el: pedido, pedido_texto: horaMadrid(t), reembolso, acuse });
}
