// La Funda · cuentas: piezas comunes de /api/* (app-registro-20261213).
// Apagado mientras la variable CUENTA_ON no valga "1" en Cloudflare.
const ORIGEN = 'https://lafunda.app';
const MIN = 60, HORA = 3600, DIA = 86400;
export const SESION_DIAS = 90;
const enc = new TextEncoder();

export const ahora = () => Math.floor(Date.now() / 1000);

export function resp(status, obj, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
  });
}
export const error = (status, codigo, mas = {}) => resp(status, { ok: false, error: codigo, ...mas });
// Cualquier otro método (p. ej. un GET a una ruta de solo POST): 405 en JSON, o 404 «apagado» con la cuenta apagada.
// Sin esto, Cloudflare contestaba con la página de la app (200, text/html). Uso: export const onRequest = otroMetodo('POST');
export const otroMetodo = permitidos => ({ env }) => String(env.CUENTA_ON || '') !== '1'
  ? error(404, 'apagado') : resp(405, { ok: false, error: 'metodo' }, { Allow: permitidos });

// Todo pasa por aquí: interruptor, origen, cabecera X-LF y JSON.
export async function entrada(ctx, { cuerpo = true } = {}) {
  const { request, env } = ctx;
  if (String(env.CUENTA_ON || '') !== '1') return { fallo: error(404, 'apagado') };
  if (!env.DB || !env.CUENTA_SAL || String(env.CUENTA_SAL).length < 32) return { fallo: error(503, 'config') };
  const origen = env.CUENTA_ORIGEN || ORIGEN;
  // POST y PUT: el navegador manda siempre Origin. GET de la propia web: el navegador no manda Origin; vale si no viene
  // de otro sitio (Sec-Fetch-Site) y trae X-LF, que desde otra web obliga a una comprobación CORS que aquí no se contesta.
  const o = request.headers.get('Origin'), sitio = request.headers.get('Sec-Fetch-Site');
  const okOrigen = o ? o === origen : (!cuerpo && (!sitio || sitio === 'same-origin'));
  if (!okOrigen || request.headers.get('X-LF') !== '1') return { fallo: error(403, 'origen') };
  let datos = {};
  if (cuerpo) {
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return { fallo: error(415, 'json') };
    const largo = +(request.headers.get('Content-Length') || 0);
    if (largo > 300 * 1024) return { fallo: error(413, 'grande') };
    const texto = await request.text();
    if (texto.length > 300 * 1024) return { fallo: error(413, 'grande') };
    try { datos = JSON.parse(texto); } catch { return { fallo: error(400, 'json') }; }
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return { fallo: error(400, 'json') };
  }
  return { datos };
}

const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export async function sha256(t) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(t))); }
export async function hmac(clave, t) {
  const k = await crypto.subtle.importKey('raw', enc.encode(clave), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(t)));
}
export function igual(a, b) { // comparación en tiempo constante
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
export function azar(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; }
export function token() { return btoa(String.fromCharCode(...azar(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
export function codigo6() {
  const b = new Uint32Array(1);
  do { crypto.getRandomValues(b); } while (b[0] >= 4294000000); // sin sesgo
  return String(b[0] % 1000000).padStart(6, '0');
}

export function correoValido(c) {
  c = String(c || '').trim().toLowerCase();
  if (c.length < 6 || c.length > 254) return '';
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(c) ? c : '';
}
export function tapar(c) { const [u, d] = String(c).split('@'); return (u ? u[0] : '') + '•••@' + (d || ''); }

// Límites contra abusos. Solo se guarda la huella de la clave; filas de más de 24 h se borran.
export async function limite(env, clave, segundos, max) {
  const v = Math.floor(ahora() / segundos) * segundos; // inicio de la ventana, en segundos
  const h = await hmac(env.CUENTA_SAL, 'lim:' + clave + ':' + segundos);
  const r = await env.DB.prepare('INSERT INTO limites (clave, ventana, cuenta) VALUES (?1, ?2, 1) ON CONFLICT(clave, ventana) DO UPDATE SET cuenta = cuenta + 1 RETURNING cuenta')
    .bind(h, v).first();
  return (r ? r.cuenta : 1) <= max;
}
export async function limpiar(env) {
  const t = ahora();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM codigos WHERE caduca < ?1').bind(t - DIA),
    env.DB.prepare('DELETE FROM sesiones WHERE caduca < ?1').bind(t),
    env.DB.prepare('DELETE FROM limites WHERE ventana < ?1').bind(t - DIA),
  ]);
}
// M3 (auditoría 21/12): con IPv6 se cuenta la red /64 (una casa tiene millones de direcciones); con IPv4, la dirección.
export function redIp(ip) {
  ip = String(ip || '').trim().toLowerCase().replace(/%.*$/, '');
  if (!ip.includes(':')) return ip || 'local';
  const m4 = ip.match(/^(?:::|(?:0{1,4}:){5})ffff:(\d{1,3}(?:\.\d{1,3}){3})$/); // IPv4 dentro de IPv6 (::ffff:1.2.3.4)
  if (m4) return m4[1];
  const p = ip.split('::');
  if (p.length > 2) return ip;
  const a = p[0] ? p[0].split(':') : [], b = p.length === 2 && p[1] ? p[1].split(':') : [];
  const g = p.length === 1 ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  if (g.length !== 8 || !g.every(x => /^[0-9a-f]{1,4}$/.test(x))) return ip;
  return g.slice(0, 4).map(x => parseInt(x, 16).toString(16)).join(':') + '::/64';
}
export async function ipHuella(env, request) {
  const dia = new Date().toISOString().slice(0, 10);
  return hmac(env.CUENTA_SAL, 'ip:' + dia + ':' + redIp(request.headers.get('CF-Connecting-IP') || 'local'));
}
// Topes en variables de Cloudflare, con valor por defecto (no se llama «tope»: estado.js y desistir.js ya usan ese nombre).
export const topeVar = (v, def) => { const n = parseInt(v, 10); return n > 0 ? n : def; };
// B11 (auditoría 21/12): límite por conexión (por hora y por día) de /api/estado, /api/portal y /api/desistir, como en /api/pagar.
export async function porConexion(env, request, nombre, hora, dia) {
  const con = nombre + ':' + (await ipHuella(env, request));
  return (await limite(env, con, HORA, hora)) && (await limite(env, con, DIA, dia));
}
export const VENTANAS = { MIN, HORA, DIA };

export function navegador(ua) {
  ua = String(ua || '');
  const so = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Otro';
  const nav = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Otro';
  return so + ' · ' + nav;
}

const COOKIE = '__Host-lfs';
export function cookieSesion(t) { return `${COOKIE}=${t}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESION_DIAS * DIA}`; }
export const cookieFuera = `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
function leerCookie(request) {
  const m = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)__Host-lfs=([A-Za-z0-9_-]{43})(?:;|$)/);
  return m ? m[1] : '';
}
export async function crearSesion(env, request, usuario) {
  const t = token(), n = ahora();
  await env.DB.prepare('INSERT INTO sesiones (huella, usuario, creada, caduca, ultimo_uso, navegador) VALUES (?1, ?2, ?3, ?4, ?3, ?5)')
    .bind(await sha256(t), usuario, n, n + SESION_DIAS * DIA, navegador(request.headers.get('User-Agent'))).run();
  return t;
}
// Devuelve { usuario, huella } o null.
export async function sesion(env, request) {
  const t = leerCookie(request);
  if (!t) return null;
  const h = await sha256(t), n = ahora();
  const s = await env.DB.prepare('SELECT usuario, caduca FROM sesiones WHERE huella = ?1').bind(h).first();
  if (!s || s.caduca < n) return null;
  await env.DB.prepare('UPDATE sesiones SET ultimo_uso = ?2 WHERE huella = ?1').bind(h, n).run();
  return { usuario: s.usuario, huella: h };
}

// Brevo: BREVO_URL solo sirve para pruebas en local; si apunta a otra web, se usa la de Brevo (la clave nunca sale a otro sitio).
const brevoUrl = env => env.BREVO_URL && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[\w\/.-]*)?$/.test(env.BREVO_URL) ? env.BREVO_URL : 'https://api.brevo.com/v3/smtp/email';

export async function mandarCodigo(env, correo, cod) {
  if (!env.BREVO_CLAVE) return false;
  const r = await fetch(brevoUrl(env), {
    method: 'POST',
    headers: { 'api-key': env.BREVO_CLAVE, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'La Funda', email: env.REMITENTE || 'lafundacontacto2608@gmail.com' },
      replyTo: { email: 'lafundacontacto2608@gmail.com' },
      to: [{ email: correo }],
      subject: `Tu código de La Funda: ${cod}`,
      textContent: `Tu código de La Funda: ${cod}. Caduca en 10 minutos. Si no lo has pedido tú, ignora este correo.\n\nLa Funda · lafunda.app · Dudas: lafundacontacto2608@gmail.com`,
    }),
  }).catch(() => null);
  return !!(r && r.ok);
}

// Aviso por no usar la cuenta (24 meses sin entrar; se borra 30 días después). Texto de Legal (16/12). Aún no lo llama nadie:
// falta programar el aviso y el borrado (lista «Antes de encender» del doc de Legal). fecha = «dd/mm/aaaa».
export async function mandarAviso(env, correo, fecha) {
  if (!env.BREVO_CLAVE || !/^\d{2}\/\d{2}\/\d{4}$/.test(fecha)) return false;
  const r = await fetch(brevoUrl(env), {
    method: 'POST',
    headers: { 'api-key': env.BREVO_CLAVE, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'La Funda', email: env.REMITENTE || 'lafundacontacto2608@gmail.com' },
      replyTo: { email: 'lafundacontacto2608@gmail.com' },
      to: [{ email: correo }],
      subject: `Tu cuenta de La Funda se borrará el ${fecha}`,
      textContent: `Hace casi 2 años que no entras en tu cuenta de La Funda. Si quieres conservarla, entra en lafunda.app antes del ${fecha}. Si no, la borraremos con todo lo guardado en ella. La Funda · lafundacontacto2608@gmail.com`,
    }),
  }).catch(() => null);
  return !!(r && r.ok);
}
