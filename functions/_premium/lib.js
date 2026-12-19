/* La Funda · Premium: piezas comunes de las funciones /api (Cloudflare Pages Functions).
   Este archivo no es una dirección: no exporta onRequest. Sin librerías: a Stripe se le llama con fetch.
   Las claves llegan como variables cifradas de Cloudflare (env); nunca van en el código.
   Variables: STRIPE_SECRETA (sk_...), STRIPE_FIRMA (whsec_...), PRECIO_MENSUAL, PRECIO_ANUAL, PRECIO_FUNDADOR (price_...),
   ORIGEN (https://lafunda.app) y la base D1 enlazada como DB (la misma de «Mi cuenta»; tablas aparte). STRIPE_API solo sirve para pruebas en local.
   CUENTA_SAL (la misma de «Mi cuenta»): /api/pagar la usa para la huella de la conexión del límite de pagos; sin ella, 503.
   Opcionales: PAGAR_HORA (5), PAGAR_DIA (20) y RESERVAS_MAX (20).
   PREMIUM_ON: el interruptor. Mientras no valga "1", todas las rutas de Premium dan 404 «apagado» (app-premiumserv-20261217). */

export const STRIPE_VERSION = '2024-06-20'; // fija la forma de las respuestas de Stripe
export const PLAZAS_FUNDADOR = 100;
export const DIA = 86400;
const ALFA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 signos, sin 0/O ni 1/I
export const RE_COD = /^LF-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
export const RE_SES = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
export const RE_TXT = /^[A-Za-z0-9._ -]{1,40}$/;

export const json = (datos, status = 200) => new Response(JSON.stringify(datos), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});
export const ahora = () => Math.floor(Date.now() / 1000);
export const fechaMadrid = seg => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(seg * 1000));
export const horaMadrid = seg => new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', dateStyle: 'long', timeStyle: 'short' }).format(new Date(seg * 1000));
export function sumaDias(fecha, n) { const d = new Date(fecha + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

export function nuevoCodigo() { // LF-XXXX-XXXX-XXXX: 60 bits al azar, sin sesgo (256 es múltiplo de 32)
  const b = new Uint8Array(12); crypto.getRandomValues(b);
  const s = Array.from(b, x => ALFA[x & 31]).join('');
  return `LF-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}
export function nuevoId() { const b = new Uint8Array(16); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2, '0')).join(''); }

export const apagado = env => String((env && env.PREMIUM_ON) || '') !== '1';
export const respApagado = () => json({ error: 'apagado' }, 404);

export const configurado = env => !!(env && env.DB && env.STRIPE_SECRETA && env.STRIPE_FIRMA && env.PRECIO_MENSUAL && env.PRECIO_ANUAL && env.PRECIO_FUNDADOR);
const origenDe = env => env.ORIGEN || 'https://lafunda.app';
export { origenDe };

/* Entrada de la app: solo POST, JSON de 2 KB como mucho y, si el navegador dice de dónde viene, solo desde la propia web. */
export async function leerPeticion(request, env) {
  if (request.method !== 'POST') return { error: json({ error: 'metodo' }, 405) };
  const origen = request.headers.get('Origin');
  if (origen && origen !== origenDe(env)) return { error: json({ error: 'origen' }, 403) };
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) return { error: json({ error: 'tipo' }, 415) };
  const texto = await request.text();
  if (texto.length > 2048) return { error: json({ error: 'grande' }, 413) };
  let datos; try { datos = JSON.parse(texto); } catch { return { error: json({ error: 'json' }, 400) }; }
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return { error: json({ error: 'json' }, 400) };
  return { datos };
}

/* Stripe por fetch. STRIPE_API solo se acepta si apunta a este ordenador (pruebas): la clave nunca sale hacia otra web. */
export class ErrorStripe extends Error { constructor(status, codigo) { super('stripe ' + status + ' ' + codigo); this.status = status; this.codigo = codigo; } }
function formulario(obj, prefijo = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const clave = prefijo ? `${prefijo}[${k}]` : k;
    if (typeof v === 'object') formulario(v, clave, out); else out.append(clave, String(v));
  }
  return out;
}
export async function stripe(env, metodo, ruta, cuerpo, idem) {
  const local = env.STRIPE_API && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(env.STRIPE_API);
  const h = { Authorization: `Bearer ${env.STRIPE_SECRETA}`, 'Stripe-Version': STRIPE_VERSION };
  if (cuerpo) h['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idem) h['Idempotency-Key'] = idem;
  const r = await fetch((local ? env.STRIPE_API : 'https://api.stripe.com') + ruta, { method: metodo, headers: h, body: cuerpo ? formulario(cuerpo).toString() : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorStripe(r.status, (d && d.error && d.error.code) || 'stripe');
  return d;
}

/* Firma de Stripe (cabecera Stripe-Signature: t=...,v1=...): HMAC-SHA256 de «t.cuerpo» con STRIPE_FIRMA, 5 minutos de margen. */
const hex = buf => Array.from(new Uint8Array(buf), x => x.toString(16).padStart(2, '0')).join('');
function igualSeguro(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
export async function firmaValida(env, cuerpo, cabecera, margen = 300) {
  if (!cabecera || !env.STRIPE_FIRMA) return false;
  let t = null; const v1 = [];
  for (const parte of cabecera.split(',')) {
    const i = parte.indexOf('='); if (i < 0) continue;
    const k = parte.slice(0, i).trim(), v = parte.slice(i + 1).trim();
    if (k === 't') t = v; else if (k === 'v1' && /^[0-9a-f]{64}$/.test(v)) v1.push(v);
  }
  if (!t || !/^\d{1,12}$/.test(t) || !v1.length || Math.abs(ahora() - Number(t)) > margen) return false;
  const enc = new TextEncoder();
  const clave = await crypto.subtle.importKey('raw', enc.encode(env.STRIPE_FIRMA), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const esperado = hex(await crypto.subtle.sign('HMAC', clave, enc.encode(`${t}.${cuerpo}`)));
  return v1.some(f => igualSeguro(f, esperado));
}

/* Fin de lo pagado de una suscripción (versión fija 2024-06-20; si no, el del primer elemento). */
export async function finPeriodo(env, sub) {
  const s = await stripe(env, 'GET', '/v1/subscriptions/' + encodeURIComponent(sub));
  const fin = s.current_period_end || (s.items && s.items.data && s.items.data[0] && s.items.data[0].current_period_end);
  if (!fin) throw new ErrorStripe(500, 'sin_periodo');
  return { fin, cliente: typeof s.customer === 'string' ? s.customer : (s.customer && s.customer.id) || null, estado: s.status };
}

/* Premium sí/no: solo activa o «de baja» con tiempo pagado por delante (hasta incluido, hora de Madrid). */
export const esPremium = (lic, hoy) => !!lic && (lic.estado === 'activa' || lic.estado === 'de baja') && lic.hasta >= hoy;
export const plazoDesistir = lic => sumaDias(fechaMadrid(lic.alta), 14); // último día para desistir (incluido)

/* Borrado (plan técnico; Legal fija los plazos). Con tope de filas por llamada; lo llaman /api/aviso y /api/estado. */
export async function limpiar(db, t = ahora()) {
  const hoy = fechaMadrid(t), hace30 = sumaDias(hoy, -30);
  await db.batch([
    db.prepare('DELETE FROM reservas WHERE caduca < ?1').bind(t),
    db.prepare('DELETE FROM limites WHERE ventana < ?1').bind(t - DIA), // límites de /api/pagar (y de «Mi cuenta»): 24 h
    db.prepare('DELETE FROM eventos WHERE rowid IN (SELECT rowid FROM eventos WHERE recibido < ?1 LIMIT 200)').bind(t - 30 * DIA),
    // 1) desistimiento: a los 30 días se borran la licencia y su registro de desistimiento
    db.prepare("DELETE FROM desistimientos WHERE codigo IN (SELECT codigo FROM licencias WHERE estado = 'desistida' AND desistido_el < ?1 LIMIT 50)").bind(hace30),
    db.prepare("DELETE FROM licencias WHERE rowid IN (SELECT rowid FROM licencias WHERE estado = 'desistida' AND desistido_el < ?1 LIMIT 50)").bind(hace30),
    // 2) baja con tiempo pagado: a los 30 días de la baja queda la fila mínima (código, plan, fechas y suscripción)…
    db.prepare("UPDATE licencias SET cliente = NULL, sesion = NULL, texto_version = NULL WHERE rowid IN (SELECT rowid FROM licencias WHERE baja_el IS NOT NULL AND baja_el < ?1 AND (cliente IS NOT NULL OR sesion IS NOT NULL OR texto_version IS NOT NULL) LIMIT 50)").bind(hace30),
    // …y esa fila se borra cuando se acaba lo pagado
    db.prepare("DELETE FROM licencias WHERE rowid IN (SELECT rowid FROM licencias WHERE baja_el IS NOT NULL AND baja_el < ?1 AND hasta < ?2 LIMIT 50)").bind(hace30, hoy),
    // 3) fin por impago (o cualquier licencia ya acabada): a los 30 días de acabarse
    db.prepare("DELETE FROM licencias WHERE rowid IN (SELECT rowid FROM licencias WHERE estado <> 'desistida' AND hasta < ?1 LIMIT 50)").bind(hace30),
  ]);
}
