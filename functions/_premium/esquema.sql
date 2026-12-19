-- La Funda · Premium: tablas de Premium en la base D1 enlazada como DB, la misma de «Mi cuenta» (se pega una vez en la consola de D1).
-- Ningún nombre de tabla coincide con los de cuenta.sql (usuarios, codigos, sesiones, datos), salvo «limites», que es la MISMA
-- tabla de cuenta.sql (misma forma; CREATE IF NOT EXISTS): /api/pagar cuenta ahí sus límites por conexión (app-pagarlimite-20261218).
-- Sin nombre, correo ni tarjeta: eso lo tiene Stripe. Está dentro de functions/, que Cloudflare no publica como archivo.
CREATE TABLE IF NOT EXISTS licencias (
  codigo TEXT PRIMARY KEY,          -- LF-XXXX-XXXX-XXXX
  plan TEXT NOT NULL,               -- mensual | anual | fundador
  estado TEXT NOT NULL,             -- activa | de baja | caducada | desistida
  alta INTEGER NOT NULL,            -- primer pago (segundos desde 1970)
  hasta TEXT NOT NULL,              -- fin de lo pagado, AAAA-MM-DD (Madrid)
  baja_el TEXT,                     -- AAAA-MM-DD de la baja (se cancela al final del periodo)
  desistido_el TEXT,                -- AAAA-MM-DD del desistimiento
  cliente TEXT,                     -- id de cliente de Stripe (cus_...)
  sub TEXT UNIQUE,                  -- id de suscripción de Stripe (sub_...)
  sesion TEXT UNIQUE,               -- id del pago de Stripe (cs_...), para entregar el código tras pagar
  texto_version TEXT                -- versión del texto aceptado (casilla de 18 años)
);
CREATE TABLE IF NOT EXISTS reservas (id TEXT PRIMARY KEY, caduca INTEGER NOT NULL);           -- plazas de fundador en pago (1 h)
CREATE TABLE IF NOT EXISTS contador (id INTEGER PRIMARY KEY CHECK (id = 1), fundadores INTEGER NOT NULL);
INSERT OR IGNORE INTO contador (id, fundadores) VALUES (1, 0);                                  -- solo sube, nunca baja
CREATE TABLE IF NOT EXISTS eventos (id TEXT PRIMARY KEY, recibido INTEGER NOT NULL);            -- avisos de Stripe ya tratados (30 días)
CREATE TABLE IF NOT EXISTS desistimientos (
  codigo TEXT PRIMARY KEY,
  pedido_el TEXT NOT NULL,          -- fecha y hora de la petición (UTC, ISO)
  reembolso TEXT NOT NULL,          -- pendiente | hecho | revisar a mano
  acuse TEXT NOT NULL               -- estado del acuse por correo
);
CREATE TABLE IF NOT EXISTS limites (              -- igual que en cuenta.sql: huella de la clave, inicio de la ventana y cuántas veces
  clave TEXT NOT NULL,
  ventana INTEGER NOT NULL,
  cuenta INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (clave, ventana)
);
