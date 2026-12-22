/* POST /api/portal {codigo} → {url}: la app abre el portal de clientes de Stripe (cancelar, cambiar la tarjeta, facturas).
   No guarda nada. Si la fila ya no tiene el cliente (fila mínima tras la baja), se lo pregunta a Stripe por la suscripción. */
import { leerPeticion, json, stripe, configurado, origenDe, RE_COD, apagado, respApagado } from '../_premium/lib.js';
import { porConexion, topeVar } from '../_lib/cuenta.js';

export async function onRequest({ request, env }) {
  if (apagado(env)) return respApagado(); // PREMIUM_ON: lo primero, antes de leer nada
  const { datos, error } = await leerPeticion(request, env); if (error) return error;
  if (!configurado(env)) return json({ error: 'sin_configurar' }, 503);
  if (!env.CUENTA_SAL || String(env.CUENTA_SAL).length < 32) return json({ error: 'sin_configurar' }, 503);
  // B11 (auditoría 21/12): límite por conexión, como en /api/pagar
  if (!(await porConexion(env, request, 'portal', topeVar(env.PORTAL_HORA, 10), topeVar(env.PORTAL_DIA, 30)))) return json({ error: 'limite' }, 429);
  const cod = typeof datos.codigo === 'string' ? datos.codigo.trim().toUpperCase() : '';
  if (!RE_COD.test(cod)) return json({ error: 'codigo' }, 400);
  const lic = await env.DB.prepare('SELECT cliente, sub, estado FROM licencias WHERE codigo = ?1').bind(cod).first();
  if (!lic || lic.estado === 'desistida') return json({ error: 'codigo' }, 404);
  try {
    let cliente = lic.cliente;
    if (!cliente && lic.sub) {
      const s = await stripe(env, 'GET', '/v1/subscriptions/' + encodeURIComponent(lic.sub));
      cliente = typeof s.customer === 'string' ? s.customer : null;
    }
    if (!cliente) return json({ error: 'codigo' }, 404);
    const p = await stripe(env, 'POST', '/v1/billing_portal/sessions', { customer: cliente, return_url: origenDe(env) + '/#tool/cuenta', locale: 'es' });
    return json({ url: p.url });
  } catch (e) {
    return json({ error: 'pasarela' }, 502);
  }
}
