/* POST /api/aviso: el webhook de Stripe. Comprueba la firma (STRIPE_FIRMA) antes de leer nada, trata cada aviso una sola vez
   y guarda solo lo de la licencia: código, plan, estado, fechas, ids de Stripe y versión del texto aceptado.
   Avisos que usa: checkout.session.completed (y async_payment_succeeded), invoice.paid, customer.subscription.updated
   y customer.subscription.deleted. Los demás se contestan 200 y no se tocan. */
import { json, configurado, firmaValida, finPeriodo, nuevoCodigo, ahora, fechaMadrid, limpiar, RE_TXT, apagado, respApagado } from '../_premium/lib.js';

const subDe = o => (typeof o.subscription === 'string' && o.subscription)
  || (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription) || null;

async function alta(env, ses) {
  if (ses.mode !== 'subscription' || ses.payment_status !== 'paid' || typeof ses.subscription !== 'string') return;
  const md = ses.metadata || {};
  const plan = ['mensual', 'anual', 'fundador'].includes(md.plan) ? md.plan : 'mensual';
  const texto = typeof md.texto === 'string' && RE_TXT.test(md.texto) ? md.texto : null;
  const { fin, cliente } = await finPeriodo(env, ses.subscription);
  const t = ahora(), db = env.DB;
  for (let i = 0; i < 3; i++) { // 3 intentos por si el código al azar ya existiera
    const codigo = nuevoCodigo();
    await db.batch([ // una sola transacción: la licencia, el contador de fundadores y la reserva
      db.prepare("INSERT OR IGNORE INTO licencias (codigo, plan, estado, alta, hasta, cliente, sub, sesion, texto_version) VALUES (?1, ?2, 'activa', ?3, ?4, ?5, ?6, ?7, ?8)")
        .bind(codigo, plan, t, fechaMadrid(fin), cliente || (typeof ses.customer === 'string' ? ses.customer : null), ses.subscription, ses.id, texto),
      // sube 1 solo si esta licencia de fundador es la que acaba de entrar (un aviso repetido no suma)
      db.prepare("UPDATE contador SET fundadores = fundadores + 1 WHERE id = 1 AND ?1 = 'fundador' AND (SELECT codigo FROM licencias WHERE sesion = ?2) = ?3")
        .bind(plan, ses.id, codigo),
      db.prepare('DELETE FROM reservas WHERE id = ?1').bind(String(md.reserva || '')),
    ]);
    const hay = await db.prepare('SELECT codigo FROM licencias WHERE sesion = ?1 OR sub = ?2').bind(ses.id, ses.subscription).first();
    if (hay) return;
  }
  throw new Error('sin_codigo');
}

async function tratar(env, ev) {
  const o = (ev.data && ev.data.object) || {}, db = env.DB, hoy = fechaMadrid(ahora());
  switch (ev.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      return alta(env, o);
    case 'invoice.paid': { // renovación: el nuevo fin se pregunta a Stripe
      const sub = subDe(o); if (!sub) return;
      const lic = await db.prepare('SELECT codigo FROM licencias WHERE sub = ?1').bind(sub).first(); if (!lic) return;
      const { fin } = await finPeriodo(env, sub);
      await db.prepare("UPDATE licencias SET hasta = ?1, estado = CASE WHEN estado = 'caducada' THEN 'activa' ELSE estado END WHERE sub = ?2 AND estado <> 'desistida'")
        .bind(fechaMadrid(fin), sub).run();
      return;
    }
    case 'customer.subscription.updated': { // baja desde el portal (o vuelta atrás)
      if (typeof o.id !== 'string') return;
      if (o.cancel_at_period_end === true || (o.cancel_at && o.status !== 'canceled'))
        await db.prepare("UPDATE licencias SET estado = 'de baja', baja_el = COALESCE(baja_el, ?1) WHERE sub = ?2 AND estado = 'activa'").bind(hoy, o.id).run();
      else if (o.status === 'active' || o.status === 'trialing')
        await db.prepare("UPDATE licencias SET estado = 'activa', baja_el = NULL WHERE sub = ?1 AND estado = 'de baja'").bind(o.id).run();
      return;
    }
    case 'customer.subscription.deleted': // fin del periodo tras la baja, o impago
      if (typeof o.id !== 'string') return;
      await db.prepare("UPDATE licencias SET estado = 'caducada', hasta = MIN(hasta, ?1) WHERE sub = ?2 AND estado <> 'desistida'").bind(hoy, o.id).run();
      return;
  }
}

export async function onRequest({ request, env, waitUntil }) {
  if (apagado(env)) return respApagado(); // PREMIUM_ON: lo primero, antes de leer nada
  if (request.method !== 'POST') return json({ error: 'metodo' }, 405);
  if (!configurado(env)) return json({ error: 'sin_configurar' }, 503);
  const cuerpo = await request.text();
  if (cuerpo.length > 512 * 1024) return json({ error: 'grande' }, 413);
  if (!(await firmaValida(env, cuerpo, request.headers.get('Stripe-Signature')))) return json({ error: 'firma' }, 400);
  let ev; try { ev = JSON.parse(cuerpo); } catch { return json({ error: 'json' }, 400); }
  if (!ev || typeof ev.id !== 'string' || typeof ev.type !== 'string' || ev.id.length > 100) return json({ error: 'json' }, 400);
  const nuevo = await env.DB.prepare('INSERT OR IGNORE INTO eventos (id, recibido) VALUES (?1, ?2)').bind(ev.id, ahora()).run();
  if (!nuevo.meta || nuevo.meta.changes !== 1) return json({ ok: true, repetido: true });
  try { await tratar(env, ev); }
  catch (e) { // se deshace la marca para que Stripe lo reintente
    await env.DB.prepare('DELETE FROM eventos WHERE id = ?1').bind(ev.id).run();
    return json({ error: 'reintentar' }, 500);
  }
  waitUntil(limpiar(env.DB).catch(() => {}));
  return json({ ok: true });
}
