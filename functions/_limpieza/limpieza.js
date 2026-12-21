// La Funda · Worker «lafunda-limpieza» (app-registro-20261213): aviso y borrado de las cuentas sin usar.
// Privacidad v4: «Si pasan 24 meses sin que entres, te avisamos por correo y, si no entras en los 30 días siguientes,
// borramos la cuenta.» Pages Functions no tiene horarios (cron): esto es un Worker APARTE que se programa una vez al día.
// Está dentro de functions/ solo para guardarlo en el repositorio sin que la web lo publique; no tiene rutas (onRequest).
// UN SOLO ARCHIVO, sin import: se pega tal cual en el editor de Cloudflare (guía «Aviso y borrado a los 24 meses»).
// APAGADO mientras la variable LIMPIEZA_ON no valga "1". Usa la MISMA base D1 que la app (enlace «DB») y el secreto BREVO_CLAVE.
// No guarda nada nuevo salvo la fecha del aviso (columna aviso_el, que se crea sola) y no escribe correos en los registros.
const DIA = 86400;
const SIN_ENTRAR = 731 * DIA;  // 24 meses (731 días: nunca antes de 24 meses de calendario)
const PLAZO = 30;              // días que se dan tras el aviso; se borra al acabar el último (día 31)
const AVISOS_MAX = 40;         // avisos por día como mucho: 250 códigos + 40 avisos < 300 de Brevo gratis
const BORRADOS_MAX = 100;      // cuentas borradas por día como mucho

const ahora = () => Math.floor(Date.now() / 1000);

// Última vez que la persona usó su cuenta: al entrar (usuarios.ultimo_acceso) o con la sesión abierta (sesiones.ultimo_uso).
const ACTIVIDAD = `MAX(u.ultimo_acceso, COALESCE((SELECT MAX(s.ultimo_uso) FROM sesiones s WHERE s.usuario = u.id), 0))`;

// dd/mm/aaaa en hora de Madrid.
export function fechaMadrid(seg) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: 'numeric' })
    .formatToParts(new Date(seg * 1000)).map(x => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year}`;
}

// Brevo: BREVO_URL solo sirve para pruebas en local; si apunta a otra web, se usa la de Brevo (la clave nunca sale a otro sitio).
const brevoUrl = env => env.BREVO_URL && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[\w\/.-]*)?$/.test(env.BREVO_URL) ? env.BREVO_URL : 'https://api.brevo.com/v3/smtp/email';

// Texto aprobado por Legal (16/12), IGUAL que mandarAviso de functions/_lib/cuenta.js (una prueba lo comprueba).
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

// La columna aviso_el (segundos) se añade sola la primera vez.
async function preparar(db) {
  try { await db.prepare('SELECT aviso_el FROM usuarios LIMIT 1').all(); }
  catch { await db.prepare('ALTER TABLE usuarios ADD COLUMN aviso_el INTEGER').run(); }
}

export async function limpiar(env) {
  const res = { apagado: false, vueltas: 0, borradas: 0, avisos: 0, fallos_correo: 0 };
  if (String(env.LIMPIEZA_ON || '') !== '1' || !env.DB) { res.apagado = true; return res; }
  const db = env.DB, n = ahora();
  await preparar(db);

  // 0) Lo mismo que limpiar() de la app, pero cada día aunque nadie pida códigos: la privacidad promete
  //    códigos borrados en 24 h y huellas de conexión de 24 h. Sesiones caducadas fuera.
  const l = await db.batch([
    db.prepare('DELETE FROM codigos WHERE caduca < ?1').bind(n - DIA),
    db.prepare('DELETE FROM sesiones WHERE caduca < ?1').bind(n),
    db.prepare('DELETE FROM limites WHERE ventana < ?1').bind(n - DIA),
  ]);
  res.limpiadas = l.reduce((s, x) => s + ((x.meta && x.meta.changes) || 0), 0);

  // 1) Quien entró después del aviso conserva su cuenta: se le quita el aviso.
  const v = await db.prepare(`UPDATE usuarios AS u SET aviso_el = NULL WHERE u.aviso_el IS NOT NULL AND ${ACTIVIDAD} > u.aviso_el`).run();
  res.vueltas = (v.meta && v.meta.changes) || 0;

  // 2) Avisados hace más de 30 días y sin entrar desde entonces: se borra todo, como «Borrar mi cuenta» (/api/borrar).
  const { results: viejas } = await db.prepare(
    `SELECT u.id, u.correo FROM usuarios u WHERE u.aviso_el IS NOT NULL AND u.aviso_el <= ?1 AND ${ACTIVIDAD} <= u.aviso_el AND ${ACTIVIDAD} < ?2 LIMIT ?3`)
    .bind(n - (PLAZO + 1) * DIA, n - SIN_ENTRAR, BORRADOS_MAX).all();
  for (const u of viejas || []) {
    await db.batch([
      db.prepare('DELETE FROM datos WHERE usuario = ?1').bind(u.id),
      db.prepare('DELETE FROM sesiones WHERE usuario = ?1').bind(u.id),
      db.prepare('DELETE FROM codigos WHERE correo = ?1').bind(u.correo),
      db.prepare('DELETE FROM usuarios WHERE id = ?1').bind(u.id),
    ]);
    res.borradas++;
  }

  // 3) 24 meses sin entrar y sin aviso: se avisa por correo (fecha = hoy + 30 días). Si Brevo falla, se para y se reintenta mañana.
  const { results: avisar } = await db.prepare(
    `SELECT u.id, u.correo FROM usuarios u WHERE u.aviso_el IS NULL AND ${ACTIVIDAD} < ?1 ORDER BY u.ultimo_acceso LIMIT ?2`)
    .bind(n - SIN_ENTRAR, AVISOS_MAX).all();
  const fecha = fechaMadrid(n + PLAZO * DIA);
  for (const u of avisar || []) {
    if (!(await mandarAviso(env, u.correo, fecha))) { res.fallos_correo++; break; }
    await db.prepare('UPDATE usuarios SET aviso_el = ?2 WHERE id = ?1 AND aviso_el IS NULL').bind(u.id, n).run();
    res.avisos++;
  }
  return res;
}

export default {
  async scheduled(evento, env, ctx) {
    const r = await limpiar(env);
    console.log('lafunda-limpieza ' + JSON.stringify(r)); // solo cifras, nunca correos
  },
  // Nadie puede lanzarlo desde fuera: cualquier visita a su dirección da 404.
  async fetch() { return new Response('Not found', { status: 404 }); },
};
