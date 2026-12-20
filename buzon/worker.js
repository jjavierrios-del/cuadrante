/**
 * Buzón de solicitudes · Servicio de Rehabilitación y Aparato Locomotor
 * ---------------------------------------------------------------------
 * Recibe las solicitudes de cambio que envían los facultativos desde la app
 * y las guarda hasta que el jefe de servicio las descarga a su bandeja.
 *
 * Variables que hay que configurar en Cloudflare (Settings → Variables):
 *   CLAVE_ENVIO  → clave que usa la app de los compañeros para enviar
 *   CLAVE_ADMIN  → clave que usa el coordinador para descargar y borrar
 *
 * Para publicar el cuadrante sin token en los dispositivos (opcional):
 *   CLAVE_PUBLICAR → contraseña que se introduce en la aplicación
 *   GITHUB_TOKEN   → token de GitHub con permiso de escritura en el repositorio
 *   GH_OWNER       → usuario de GitHub (p. ej. jjavierrios-del)
 *   GH_REPO        → nombre del repositorio (p. ej. cuadrante)
 *   GH_REPO_DATOS  → (v202) repositorio PRIVADO con una copia exacta de los datos (p. ej. cuadrante-datos)
 *   GH_BRANCH      → rama, opcional (por defecto main)
 *
 * Para el calendario suscrito (opcional):
 *   CLAVE_CALENDARIO → clave que se añade a la dirección del calendario
 *   CLAVE_ADMVO      → contraseña de los administrativos para marcar cambios reajustados
 *
 * Y un almacén KV enlazado con el nombre:  BUZON
 */


// ================= CALENDARIO SUSCRITO =================
// Devuelve los turnos de un facultativo en formato de calendario, leyendo
// siempre el cuadrante publicado. Al estar suscrito, el calendario del móvil
// se actualiza solo cuando cambia el cuadrante.
const HORARIO_CAL = {
  manana:  { ini: "080000", fin: "150000" },
  tarde:   { ini: "150000", fin: "200000" },
  urgencia:{ ini: "090000", fin: "210000" },
  traficoHoras: 4
};
const ABS_CAL = { V: "Vacaciones", A: "Ausencia", B: "Ausencia", P: "Permiso", L: "Libranza" };
const esTraficoCal = (c) => !!c && /^TF[MT][123]$/.test(c);

function nombreActividadCal(code) {
  if (!code) return "";
  // Las guardias se muestran siempre como URG, sea festivo o no
  if (code === "URG" || code === "URGLV" || code === "URGF") return "URG";
  // El resto conserva la misma nomenclatura del cuadrante
  return code;
}
const escCal = (t) => String(t || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
const pad2 = (n) => String(n).padStart(2, "0");

function sumarHorasCal(dkey, hhmmss, horas) {
  const h = parseInt(hhmmss.slice(0, 2), 10), m = parseInt(hhmmss.slice(2, 4), 10);
  const pr = dkey.split("-").map(Number);
  const d = new Date(Date.UTC(pr[0], pr[1] - 1, pr[2], h + horas, m));
  return {
    fecha: d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate()),
    hora: pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + "00"
  };
}

function construirICS(datos, pid, meses) {
  const p = (datos.physicians || []).find((x) => x.id === pid || x.name === pid);
  if (!p) return null;
  const asg = datos.assignments || {};
  const horasTf = datos.traficoHoras || {};
  const libres = datos.diasLibres || {};
  const sello = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const L = [];
  let n = 0;

  const evento = (dk, ini, fin, titulo, finFecha) => {
    n++;
    L.push("BEGIN:VEVENT",
      "UID:cuadrante-" + p.id + "-" + dk + "-" + n + "@rhb",
      "DTSTAMP:" + sello,
      "DTSTART;TZID=Europe/Madrid:" + dk.replace(/-/g, "") + "T" + ini,
      "DTEND;TZID=Europe/Madrid:" + (finFecha || dk).replace(/-/g, "") + "T" + fin,
      "SUMMARY:" + escCal(titulo),
      "DESCRIPTION:Cuadrante del Servicio de Rehabilitación",
      "END:VEVENT");
  };
  const eventoDia = (dk, titulo) => {
    n++;
    const sig = sumarHorasCal(dk, "120000", 24).fecha;
    L.push("BEGIN:VEVENT",
      "UID:cuadrante-" + p.id + "-" + dk + "-" + n + "@rhb",
      "DTSTAMP:" + sello,
      "DTSTART;VALUE=DATE:" + dk.replace(/-/g, ""),
      "DTEND;VALUE=DATE:" + sig.replace(/-/g, ""),
      "SUMMARY:" + escCal(titulo),
      "TRANSP:TRANSPARENT",
      "END:VEVENT");
  };

  for (const par of meses) {
    // Cada elemento es [año, mes]; se aceptan también números sueltos (mes del año publicado)
    const year = Array.isArray(par) ? par[0] : (datos.year || new Date().getFullYear());
    const mo = Array.isArray(par) ? par[1] : par;
    // Solo se publican los meses que el coordinador ha marcado como OFICIALES.
    // Mientras tanto el mes es un borrador y no llega a los calendarios; una vez
    // oficial, se publica y recoge también todos los cambios posteriores.
    if (!(datos.official && datos.official[year + "-" + pad2(mo + 1)])) continue;
    const dim = new Date(year, mo + 1, 0).getDate();
    for (let d = 1; d <= dim; d++) {
      const dk = year + "-" + pad2(mo + 1) + "-" + pad2(d);
      // Los días de no disponibilidad no se exportan al calendario personal
      const a = asg[p.id + "|" + dk];
      if (!a) continue;
      if (a.f) {
        if (a.f === "URG" || a.f === "URGLV" || a.f === "URGF") {
          evento(dk, HORARIO_CAL.urgencia.ini, HORARIO_CAL.urgencia.fin, nombreActividadCal(a.f));
        } else if (ABS_CAL[a.f]) {
          eventoDia(dk, ABS_CAL[a.f]);
        }
        continue;
      }
      if (a.m) {
        if (esTraficoCal(a.m)) {
          const h = ((horasTf[p.id + "|" + dk + "|m"] || "08:00").replace(":", "")) + "00";
          const f = sumarHorasCal(dk, h, HORARIO_CAL.traficoHoras);
          evento(dk, h, f.hora, nombreActividadCal(a.m), f.fecha);
        } else {
          evento(dk, HORARIO_CAL.manana.ini, HORARIO_CAL.manana.fin, nombreActividadCal(a.m));
        }
      }
      if (a.t) {
        if (esTraficoCal(a.t)) {
          const h = ((horasTf[p.id + "|" + dk + "|t"] || "15:00").replace(":", "")) + "00";
          const f = sumarHorasCal(dk, h, HORARIO_CAL.traficoHoras);
          evento(dk, h, f.hora, nombreActividadCal(a.t), f.fecha);
        } else {
          evento(dk, HORARIO_CAL.tarde.ini, HORARIO_CAL.tarde.fin, nombreActividadCal(a.t));
        }
      }
    }
  }

  return [
    "BEGIN:VCALENDAR", "VERSION:2.0",
    "PRODID:-//Servicio de Rehabilitacion y Aparato Locomotor//Cuadrante//ES",
    "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:" + escCal("Cuadrante " + p.name),
    "X-WR-TIMEZONE:Europe/Madrid",
    "REFRESH-INTERVAL;VALUE=DURATION:PT2H",
    "X-PUBLISHED-TTL:PT2H",
    "BEGIN:VTIMEZONE", "TZID:Europe/Madrid",
    "BEGIN:DAYLIGHT", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "TZNAME:CEST",
    "DTSTART:19700329T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "END:DAYLIGHT",
    "BEGIN:STANDARD", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "TZNAME:CET",
    "DTSTART:19701025T030000", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "END:STANDARD",
    "END:VTIMEZONE"
  ].concat(L).concat(["END:VCALENDAR"]).join("\r\n");
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store"
};

// Guarda el cuadrante reintentando si dos personas escriben a la vez.
// GitHub responde 409 cuando la versión que teníamos ha quedado atrás;
// en ese caso se vuelve a leer y se aplica el cambio sobre lo más reciente.
async function editarCuadrante(env, mensaje, modificar) {
  const rama = env.GH_BRANCH || "main";
  const api = "https://api.github.com/repos/" + env.GH_OWNER + "/" + repoDatos(env) + "/contents/data.json";      // v248
  const cabeceras = {
    "Authorization": "Bearer " + env.GITHUB_TOKEN,
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "buzon-cuadrante"
  };
  for (let intento = 0; intento < 4; intento++) {
    const actual = await fetch(api + "?ref=" + encodeURIComponent(rama) + "&t=" + Date.now(), { headers: cabeceras });
    if (!actual.ok) return { error: "No se ha podido leer el cuadrante.", status: 502 };
    const meta = await actual.json();
    let datos;
    try {
      const bin = atob(String(meta.content || "").replace(/\n/g, ""));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      datos = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) { return { error: "Cuadrante ilegible.", status: 502 }; }

    const r = modificar(datos);
    if (r && r.error) return r;                    // el cambio no procede
    if (r && r.sinCambios) return { ok: true };

    datos.publishedAt = new Date().toISOString();
    datos.publishedBy = "administrativo";
    const texto = JSON.stringify(datos);
    const binario = bytesABinario(new TextEncoder().encode(texto));
    const guardar = await fetch(api, {
      method: "PUT",
      headers: { ...cabeceras, "Content-Type": "application/json" },
      body: JSON.stringify({ message: mensaje, content: btoa(binario), branch: rama, sha: meta.sha })
    });
    if (guardar.ok) {
      try { await env.BUZON.put("pub-ultima", datos.publishedAt); } catch (e) { /* solo es una ayuda para detectar choques */ }
      await trasGuardarDatos(env, texto, textoB64(texto), mensaje, datos.publishedAt);          // v202/v246/v248
      return { ok: true, extra: r && r.extra };
    }
    if (guardar.status !== 409) {
      return { error: "No se ha podido guardar (" + guardar.status + ").", status: 502 };
    }
    // Choque: alguien guardó primero. Se espera un poco y se reintenta.
    await new Promise(res => setTimeout(res, 250 + intento * 350));
  }
  return { error: "El cuadrante está recibiendo muchos cambios a la vez. Inténtalo de nuevo.", status: 409 };
}

// ================= ESPEJO PRIVADO DE LOS DATOS (v202, fase 1 de la opción A) =================
// Cada escritura de data.json o de archivo/AAAA-MM.json en el repositorio público se repite en el
// repositorio privado GH_REPO_DATOS. De momento manda el público; el privado se va quedando al día
// para que, cuando la app lea de aquí (fase 2), se pueda dejar de publicar los datos (fase 3).
// Un fallo del espejo nunca hace fallar la escritura principal: se apunta en KV `espejo`.
async function espejoPrivado(env, ruta, contenidoB64, mensaje, sello) {
  if (!env.GH_REPO_DATOS || !env.GITHUB_TOKEN || !env.GH_OWNER) return { omitido: true };
  const rama = env.GH_BRANCH || "main";
  const base = "https://api.github.com/repos/" + env.GH_OWNER + "/" + env.GH_REPO_DATOS + "/contents/";
  const cab = { "Authorization": "Bearer " + env.GITHUB_TOKEN, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "buzon-cuadrante" };
  const estado = (await env.BUZON.get("espejo", "json")) || {};
  try {
    for (let intento = 0; intento < 3; intento++) {
      // La versión actual (sha) se mira en el listado de la carpeta: no descarga el archivo
      const carpeta = ruta.indexOf("/") >= 0 ? ruta.slice(0, ruta.lastIndexOf("/")) : "";
      const nombre = ruta.slice(ruta.lastIndexOf("/") + 1);
      let sha = null;
      const l = await fetch(base + carpeta + "?ref=" + encodeURIComponent(rama) + "&t=" + Date.now(), { headers: cab });
      if (l.ok) { const lista = await l.json().catch(() => []); const f = Array.isArray(lista) ? lista.find((x) => x && x.name === nombre) : null; if (f) sha = f.sha; }
      else if (l.status !== 404) throw new Error("no se ha podido leer el repositorio privado (" + l.status + ")");
      const g = await fetch(base + ruta, { method: "PUT", headers: { ...cab, "Content-Type": "application/json" },
        body: JSON.stringify({ message: mensaje, content: contenidoB64, branch: rama, ...(sha ? { sha } : {}) }) });
      if (g.ok) {
        estado.ok = { at: new Date().toISOString(), ruta: ruta };
        if (ruta === "data.json" && sello) estado.datos = sello;        // versión del cuadrante que ya está en el privado
        delete estado.error;
        await env.BUZON.put("espejo", JSON.stringify(estado));
        return { ok: true };
      }
      if (g.status !== 409 && g.status !== 422) throw new Error("GitHub ha rechazado la copia privada (" + g.status + ")");
      await new Promise((z) => setTimeout(z, 300 + intento * 300));
    }
    throw new Error("choque repetido al guardar la copia privada");
  } catch (e) {
    estado.error = { at: new Date().toISOString(), ruta: ruta, motivo: String(e && e.message || e).slice(0, 160) };
    await env.BUZON.put("espejo", JSON.stringify(estado));
    return { error: estado.error.motivo };
  }
}
function textoB64(texto) { return btoa(bytesABinario(new TextEncoder().encode(texto))); }

// ================= SOLO REPOSITORIO PRIVADO (v248, fase 3 · paso 2) =================
// Con DATOS_SOLO_PRIVADO = "1" (wrangler.toml) y GH_REPO_DATOS configurado, el cuadrante y el archivo se escriben y se
// leen SOLO en el repositorio privado; al público solo va la copia cifrada (`datos.cifrado.bin`). Sin la variable, todo
// sigue como en la fase 2 (manda el público y el privado es espejo). Volver atrás = quitar la variable y desplegar.
const soloPrivado = (env) => env.DATOS_SOLO_PRIVADO === "1" && !!env.GH_REPO_DATOS;
const repoDatos = (env) => soloPrivado(env) ? env.GH_REPO_DATOS : env.GH_REPO;
// Tras escribir data.json en el repositorio que manda: espejo (fase 2) o anotar que el privado está al día (fase 3),
// y después la copia cifrada. Nunca hace fallar la escritura principal.
async function trasGuardarDatos(env, texto, contenidoB64, mensaje, sello) {
  if (soloPrivado(env)) {
    const estado = (await env.BUZON.get("espejo", "json")) || {};
    estado.ok = { at: new Date().toISOString(), ruta: "data.json" }; if (sello) estado.datos = sello; delete estado.error;
    await env.BUZON.put("espejo", JSON.stringify(estado));
  } else await espejoPrivado(env, "data.json", contenidoB64, mensaje, sello);
  await copiaCifrada(env, texto, sello);
}
// data.json del repositorio que manda, como texto (la API sirve también repositorios privados)
async function leerDatosTexto(env) {
  const r = await fetch("https://api.github.com/repos/" + env.GH_OWNER + "/" + repoDatos(env) + "/contents/data.json?ref=" + encodeURIComponent(env.GH_BRANCH || "main") + "&t=" + Date.now(), {
    headers: { "Authorization": "Bearer " + env.GITHUB_TOKEN, "Accept": "application/vnd.github.raw", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "buzon-cuadrante" } });
  return r;
}

// ================= COPIA CIFRADA DE RESERVA (v246, fase 3 · paso 1) =================
// Cada escritura del cuadrante deja en el repositorio PÚBLICO `datos.cifrado.bin`: «CQC1» + iv (12 bytes) + el cuadrante
// cifrado con AES-GCM 256, con una clave aleatoria que solo conoce el servidor (KV `clave-copia`) y que cada dispositivo
// pide una vez con su clave (`/clave-copia`). Si Cloudflare no responde (bloqueos de operadoras), la app lee esta copia de
// GitHub y la descifra en el móvil. Sin la clave, el archivo es ilegible. Sin comprimir: gzip costaría ~8 ms de CPU
// (límite del plan gratuito: 10 ms); así cuesta lo mismo que el espejo privado (~2-3 ms).
// Un fallo nunca hace fallar la escritura principal: se apunta en KV `cifrada` y lo vigila la salud nocturna.
const ARCHIVO_CIFRADO = "datos.cifrado.bin";
function b64Bytes(b64) { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
async function claveCopia(env) {
  let k = await env.BUZON.get("clave-copia");
  if (!k) { k = btoa(bytesABinario(crypto.getRandomValues(new Uint8Array(32)))); await env.BUZON.put("clave-copia", k); }
  return k;
}
async function copiaCifrada(env, texto, sello) {
  if (!env.GITHUB_TOKEN || !env.GH_OWNER || !env.GH_REPO) return { omitido: true };
  const estado = (await env.BUZON.get("cifrada", "json")) || {};
  try {
    const clave = await crypto.subtle.importKey("raw", b64Bytes(await claveCopia(env)), "AES-GCM", false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, clave, new TextEncoder().encode(texto)));
    const archivo = new Uint8Array(16 + ct.length);
    archivo.set([0x43, 0x51, 0x43, 0x31], 0); archivo.set(iv, 4); archivo.set(ct, 16);          // «CQC1» + iv + cifrado
    const contenido = btoa(bytesABinario(archivo));
    const rama = env.GH_BRANCH || "main";
    const base = "https://api.github.com/repos/" + env.GH_OWNER + "/" + env.GH_REPO + "/contents/";
    const cab = { "Authorization": "Bearer " + env.GITHUB_TOKEN, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "buzon-cuadrante" };
    for (let intento = 0; intento < 3; intento++) {
      // La versión actual (sha) se mira en el listado de la raíz: no descarga el archivo
      let sha = null;
      const l = await fetch(base + "?ref=" + encodeURIComponent(rama) + "&t=" + Date.now(), { headers: cab });
      if (l.ok) { const lista = await l.json().catch(() => []); const f = Array.isArray(lista) ? lista.find((x) => x && x.name === ARCHIVO_CIFRADO) : null; if (f) sha = f.sha; }
      else throw new Error("no se ha podido leer el repositorio (" + l.status + ")");
      const g = await fetch(base + ARCHIVO_CIFRADO, { method: "PUT", headers: { ...cab, "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Copia cifrada " + (sello || ""), content: contenido, branch: rama, ...(sha ? { sha } : {}) }) });
      if (g.ok) { estado.ok = { at: new Date().toISOString(), sello: sello || "" }; delete estado.error; await env.BUZON.put("cifrada", JSON.stringify(estado)); return { ok: true }; }
      if (g.status !== 409 && g.status !== 422) throw new Error("GitHub ha rechazado la copia cifrada (" + g.status + ")");
      await new Promise((z) => setTimeout(z, 300 + intento * 300));
    }
    throw new Error("choque repetido al guardar la copia cifrada");
  } catch (e) {
    estado.error = { at: new Date().toISOString(), motivo: String(e && e.message || e).slice(0, 160) };
    await env.BUZON.put("cifrada", JSON.stringify(estado));
    return { error: estado.error.motivo };
  }
}

// v201: registro de cambios. Mismo formato que la app: celda «m/t/f» y una anotación por acción.
function regCeldaTxt(a) { return a && (a.m || a.t || a.f) ? [a.m || "", a.t || "", a.f || ""].join("/") : ""; }
function regAnotarServidor(datos, accion, celdas) {
  // Solo los meses oficiales o cerrados para administrativos (decisión de Javier)
  celdas = (celdas || []).filter((c) => { if (!c || c.a === c.d) return false; const mk = String(c.k).split("|")[1].slice(0, 7); return !!((datos.official || {})[mk] || (datos.cerradoAdm || {})[mk]); });
  if (!celdas.length) return;
  datos.registro = (datos.registro && typeof datos.registro === "object") ? datos.registro : {};
  const id = "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  datos.registro[id] = { at: new Date().toISOString(), mes: celdas[0].k.split("|")[1].slice(0, 7), por: "Administración", accion: accion, det: "", n: celdas.length, celdas: celdas };
}

function bytesABinario(bytes) {
  let out = "";
  const BLOQUE = 0x8000;
  for (let i = 0; i < bytes.length; i += BLOQUE) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + BLOQUE));
  }
  return out;
}

// ================= AVISOS AL MÓVIL (v178) =================
// Cada dispositivo se apunta (suscripción) a nombre de un facultativo, del coordinador
// o de administración. Cuando ocurre algo que le afecta se le manda un «toque» SIN
// contenido: el propio dispositivo lee el cuadrante publicado y compone el texto.
// Así por el servicio de notificaciones de Apple/Google no viaja ningún dato.
//   VAPID_PRIVADA → secreto con la clave de firma (JWK). Sin él, no se envía nada.
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const PID_COORD = "__coord__", PID_ADMVO = "__admvo__";
const VER_MEM = {};       // v248: última versión anotada por persona (memoria del servidor, ahorra lecturas)
const LECT_MEM = {};          // v202: última lectura anotada por persona en esta instancia
const MAX_DISPOSITIVOS = 8;          // por persona
const b64u = (buf) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let t = ""; for (let i = 0; i < bytes.length; i++) t += String.fromCharCode(bytes[i]);
  return btoa(t).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64uTexto = (t) => b64u(new TextEncoder().encode(t));
const deB64u = (t) => { const b = atob(String(t).replace(/-/g, "+").replace(/_/g, "/")); const o = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; };
function endpointValido(u) {
  try { const x = new URL(u); return x.protocol === "https:" && PUSH_HOSTS.some((r) => r.test(x.hostname)); }
  catch (e) { return false; }
}
async function huella(txt) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(txt)));
  let o = ""; for (let i = 0; i < 12; i++) o += h[i].toString(16).padStart(2, "0");
  return o;
}
// Hora actual en Madrid (0–23). HORA_PRUEBA solo existe en las pruebas.
function horaMadrid(env) {
  if (env.HORA_PRUEBA !== undefined) return Number(env.HORA_PRUEBA);
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", hour: "2-digit", hour12: false }).format(new Date())) % 24;
}
// Día de la semana en Madrid (0 = domingo … 6 = sábado). DIA_PRUEBA solo existe en las pruebas.
function diaMadrid(env) {
  if (env.DIA_PRUEBA !== undefined) return Number(env.DIA_PRUEBA);
  const d = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", weekday: "short" }).format(new Date());
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(d);
}
// v215 (decisión de Javier): los avisos suenan de lunes a viernes de 9:00 a 15:00. Fuera de ese
// tramo (tardes, noches, sábados y domingos) no se envía nada: queda en cola y se entrega junto
// a las 9:00 del siguiente día de lunes a viernes. Antes: todos los días de 9:00 a 21:00.
const HORA_INICIO = 9, HORA_FIN = 15;
const enSilencio = (env) => {
  const h = horaMadrid(env), d = diaMadrid(env);
  return d === 0 || d === 6 || h >= HORA_FIN || h < HORA_INICIO;
};
// La cola y los motivos aguantan 5 días: lo del viernes por la tarde espera hasta el lunes.
const TTL_ESPERA = 60 * 60 * 24 * 5;
// Solo se avisa a facultativos y a administración por esta vía (nunca al propio coordinador)
const pidAvisable = (p) => p === PID_ADMVO || /^[a-z0-9]{4,16}$/.test(String(p || ""));

async function enviarToques(env, pids) {
  if (!env.VAPID_PRIVADA) return { enviados: 0, motivo: "sin clave" };
  let jwk;
  try { jwk = JSON.parse(env.VAPID_PRIVADA); } catch (e) { return { enviados: 0, motivo: "clave ilegible" }; }
  const clave = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const xy = new Uint8Array(65); xy[0] = 4; xy.set(deB64u(jwk.x), 1); xy.set(deB64u(jwk.y), 33);
  const publica = b64u(xy);
  const tokens = {};                 // un token por servicio de notificaciones
  const token = async (aud) => {
    if (tokens[aud]) return tokens[aud];
    const cab = b64uTexto(JSON.stringify({ typ: "JWT", alg: "ES256" }));
    const cuerpo = b64uTexto(JSON.stringify({ aud: aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_CONTACTO || "https://jjavierrios-del.github.io/cuadrante/" }));
    const firma = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, clave, new TextEncoder().encode(cab + "." + cuerpo));
    return (tokens[aud] = cab + "." + cuerpo + "." + b64u(firma));
  };
  let enviados = 0, caducados = 0;
  const vistos = {};
  for (const pid of pids) {
    if (!pid || vistos[pid]) continue; vistos[pid] = 1;
    const lista = await env.BUZON.list({ prefix: "push:" + pid + ":" });
    for (const k of lista.keys) {
      const sub = await env.BUZON.get(k.name, "json");
      if (!sub || !endpointValido(sub.endpoint)) { await env.BUZON.delete(k.name); continue; }
      try {
        const r = await fetch(sub.endpoint, {
          method: "POST",
          headers: { "TTL": "86400", "Urgency": "normal", "Content-Length": "0",
                     "Authorization": "vapid t=" + (await token(new URL(sub.endpoint).origin)) + ", k=" + publica }
        });
        if (r.status === 404 || r.status === 410) { await env.BUZON.delete(k.name); caducados++; }   // el dispositivo ya no existe
        else if (r.ok) enviados++;
      } catch (e) { /* fallo puntual de red: se reintentará en el siguiente aviso */ }
    }
  }
  return { enviados, caducados };
}
// v190: motivo de cada aviso al coordinador y a administración. El móvil lo consulta para escribir
// el texto (antes lo deducía del cuadrante publicado, que GitHub tarda unos minutos en servir, y
// ponía «solicitud nueva» cuando en realidad era un reajuste de administración).
async function anotarMotivo(env, pids, motivo) {
  if (!motivo) return;
  for (const pid of pids) {
    // v199: a los compañeros solo se les anota el recordatorio de custodia (lo leen con la clave de envío)
    if (pid !== PID_COORD && pid !== PID_ADMVO && !(motivo.t === "custodia" && /^[a-z0-9]{4,16}$/.test(String(pid)))) continue;
    const k = "mot:" + pid;
    const lista = ((await env.BUZON.get(k, "json")) || []).concat([Object.assign({ at: new Date().toISOString() }, motivo)]).slice(-12);
    await env.BUZON.put(k, JSON.stringify(lista), { expirationTtl: TTL_ESPERA });
  }
}
// Avisa a esas personas ahora o, fuera del horario de avisos, lo deja en cola hasta las 9:00 del siguiente día laborable
async function avisar(env, pids, motivo) {
  try {
    await anotarMotivo(env, pids, motivo);
    if (enSilencio(env)) {
      for (const pid of pids) if (pid) await env.BUZON.put("cola:" + pid, "1", { expirationTtl: TTL_ESPERA });
      return { enCola: true };
    }
    return await enviarToques(env, pids);
  } catch (e) { return { error: String(e && e.message || e) }; }
}
async function vaciarCola(env) {
  const lista = await env.BUZON.list({ prefix: "cola:" });
  const pids = lista.keys.map((k) => k.name.slice(5));
  if (!pids.length) return { enviados: 0 };
  const r = await enviarToques(env, pids);
  for (const k of lista.keys) await env.BUZON.delete(k.name);
  return r;
}

// ================= COPIA NOCTURNA (v178) =================
// Cada madrugada guarda el cuadrante publicado, se abra o no la aplicación.
// Mismo formato que las copias manuales: aparece en la misma lista y dura 180 días.
// No se interpreta el archivo (ahorra cálculo): se guarda tal cual.
async function copiaNocturna(env) {
  if (!env.GH_OWNER || !env.GH_REPO) return { hecho: false, motivo: "sin destino" };
  const rama = env.GH_BRANCH || "main";
  // v248: con solo privado se lee del privado por la API (raw.githubusercontent no sirve repositorios privados)
  const r = soloPrivado(env) ? await leerDatosTexto(env)
    : await fetch("https://raw.githubusercontent.com/" + env.GH_OWNER + "/" + env.GH_REPO + "/" + rama + "/data.json?t=" + Date.now());
  if (!r.ok) return { hecho: false, motivo: "no se ha podido leer (" + r.status + ")" };
  const texto = await r.text();
  if (texto.length < 100 || texto.length > 3000000 || texto[0] !== "{") return { hecho: false, motivo: "contenido no válido" };
  const m = texto.match(/"publishedAt":"([^"]+)"/);
  const version = m ? m[1] : "";
  if (version && (await env.BUZON.get("copia-noche-ultima")) === version) return { hecho: false, motivo: "sin cambios desde la última" };
  const sello = new Date().toISOString().replace(/[:.]/g, "-");
  const ttl = { expirationTtl: 60 * 60 * 24 * 180 };
  await env.BUZON.put("copia:" + sello, texto, ttl);
  await env.BUZON.put("copia-info:" + sello, JSON.stringify({ fecha: new Date().toISOString(), nota: "Copia nocturna automática", bytes: texto.length }), ttl);
  if (version) await env.BUZON.put("copia-noche-ultima", version, ttl);
  return { hecho: true, bytes: texto.length };
}

// ================= SALUD NOCTURNA (v197) =================
// Tras la copia nocturna se comprueba el permiso (token) de GitHub con el que el servidor publica:
// si funciona y cuándo caduca (GitHub lo dice en la cabecera github-authentication-token-expiration).
// Se avisa al coordinador 30, 14, 7 y 1 día antes de caducar (una vez por tramo), cada noche si el
// permiso ya no funciona, y si la copia nocturna falla. Los avisos de madrugada salen a las 9:00.
// El estado queda en «salud» para el panel de Pendientes (GET /salud?admin=).
const SALUD_TRAMOS = [1, 7, 14, 30];
function fechaCaducidad(txt) {
  const m = String(txt || "").match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*(UTC|Z|[+-]\d{2}:?\d{2})?/);
  if (!m) return null;
  let zona = m[3] || "Z";
  if (zona === "UTC") zona = "Z";
  else if (/^[+-]\d{4}$/.test(zona)) zona = zona.slice(0, 3) + ":" + zona.slice(3);
  const d = new Date(m[1] + "T" + m[2] + zona);
  return isNaN(d) ? null : d.toISOString();
}
const fechaCorta = (iso) => { const p = String(iso).slice(0, 10).split("-"); return p[2] + "/" + p[1] + "/" + p[0]; };
async function revisarSalud(env, copia) {
  const ahora = new Date();
  const anterior = (await env.BUZON.get("salud", "json")) || {};
  const salud = { at: ahora.toISOString(), copia: { ok: true, motivo: "" }, token: { ok: false } };
  // Copia: «sin cambios» no es un fallo
  if (copia && !copia.hecho && copia.motivo !== "sin cambios desde la última") salud.copia = { ok: false, motivo: String(copia.motivo || "error") };
  // Permiso de GitHub
  if (!env.GITHUB_TOKEN || !env.GH_OWNER || !env.GH_REPO) salud.token = { ok: false, estado: 0, motivo: "El servidor no tiene configurado el token de GitHub." };
  else {
    try {
      const r = await fetch("https://api.github.com/repos/" + env.GH_OWNER + "/" + env.GH_REPO, {
        headers: { "Authorization": "Bearer " + env.GITHUB_TOKEN, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "buzon-cuadrante" } });
      const caduca = fechaCaducidad(r.headers.get("github-authentication-token-expiration"));
      let escribir = true;
      if (r.ok) { try { const j = await r.json(); if (j && j.permissions && j.permissions.push === false) escribir = false; } catch (e) { /* sin detalle de permisos */ } }
      salud.token = { ok: r.ok && escribir, estado: r.status, caduca: caduca };
      if (r.status === 401) salud.token.motivo = "GitHub rechaza el token: ha caducado o se ha revocado.";
      else if (r.ok && !escribir) salud.token.motivo = "El token ya no tiene permiso de escritura en el repositorio.";
      else if (!r.ok) salud.token.motivo = "GitHub no ha respondido bien (" + r.status + ").";
    } catch (e) { salud.token = { ok: false, estado: 0, motivo: "No se ha podido contactar con GitHub." }; }
  }
  if (salud.token.caduca) salud.token.dias = Math.ceil((Date.parse(salud.token.caduca) - ahora.getTime()) / 864e5);
  // Fallos seguidos (un fallo suelto de red de GitHub no merece aviso; un 401 sí, a la primera)
  salud.token.fallos = salud.token.ok ? 0 : ((anterior.token && anterior.token.fallos) || 0) + 1;
  salud.copia.fallos = salud.copia.ok ? 0 : ((anterior.copia && anterior.copia.fallos) || 0) + 1;
  // Qué avisar
  const avisos = [];
  const t = salud.token;
  salud.avisoToken = anterior.avisoToken || "";
  const grave = t.estado === 401 || t.estado === 200 || !env.GITHUB_TOKEN;   // 200 sin permiso de escritura
  if (!t.ok && (grave || t.fallos >= 2)) {
    avisos.push("La app no puede publicar: " + (t.motivo || "el token de GitHub no funciona") + " Hay que renovarlo.");
  } else if (t.ok && typeof t.dias === "number") {
    const tramo = SALUD_TRAMOS.find((n) => t.dias <= n);
    const marca = t.caduca + "|" + tramo;
    if (tramo && anterior.avisoToken !== marca) {
      avisos.push(t.dias <= 1 ? "El token de GitHub caduca mañana (" + fechaCorta(t.caduca) + "): renuévalo hoy o la app dejará de publicar."
        : "El token de GitHub caduca en " + t.dias + " días (" + fechaCorta(t.caduca) + "). Renuévalo antes para que la app siga publicando.");
      salud.avisoToken = marca;
    }
  }
  if (!salud.copia.ok) avisos.push("La copia nocturna del cuadrante ha fallado: " + salud.copia.motivo + ".");
  // v202: el espejo privado de los datos
  if (env.GH_REPO_DATOS) {
    const esp = (await env.BUZON.get("espejo", "json")) || {}; const ult = await env.BUZON.get("pub-ultima");
    salud.espejo = { ok: !esp.error && !!esp.datos && esp.datos === ult, ultimo: esp.ok || null, error: esp.error || null };
    if (esp.error && (!esp.ok || esp.error.at > esp.ok.at)) avisos.push("La copia privada de los datos ha fallado: " + esp.error.motivo + ".");
  }
  // v246: la copia cifrada de reserva
  { const cif = (await env.BUZON.get("cifrada", "json")) || {}; const ult = await env.BUZON.get("pub-ultima");
    salud.cifrada = { ok: !cif.error && !!cif.ok && cif.ok.sello === ult, ultimo: cif.ok || null, error: cif.error || null };
    if (cif.error && (!cif.ok || cif.error.at > cif.ok.at)) avisos.push("La copia cifrada de reserva ha fallado: " + cif.error.motivo + "."); }
  salud.avisos = avisos;
  await env.BUZON.put("salud", JSON.stringify(salud));
  if (avisos.length) await avisar(env, [PID_COORD], { t: "salud", txt: avisos.join(" ") });
  return salud;
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS }
  });

export default {
  // Temporizadores: copia nocturna y entrega de los avisos retenidos por la noche
  async scheduled(event, env, ctx) {
    const tarea = (async () => {
      if (event.cron === "0 2 * * *") {
        let copia;
        try { copia = await copiaNocturna(env); } catch (e) { copia = { hecho: false, motivo: "error inesperado (" + String(e && e.message || e).slice(0, 80) + ")" }; }
        try { await revisarSalud(env, copia); } catch (e) { /* la comprobación nunca debe romper la copia */ }
        return copia;
      }
      // de las dos horas programadas, solo una es las 9:00 de Madrid; sábado y domingo la cola sigue esperando
      if (horaMadrid(env) === HORA_INICIO && !enSilencio(env)) return vaciarCola(env);
      return null;
    })();
    if (ctx && ctx.waitUntil) ctx.waitUntil(tarea);
    return tarea;
  },

  // Entrada: aplica el límite de intentos con contraseña incorrecta (v181) y atiende la petición
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    const ruta = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    const vigilada = !RUTAS_SIN_FRENO[ruta];
    if (vigilada && bloqueado(request)) return json({ error: MSG_FRENO }, 429);
    const r = await atender(request, env, ctx);
    // Una respuesta «contraseña incorrecta» cuenta como intento fallido
    if (vigilada && r.status === 403 && (await falloClave(request, env))) return json({ error: MSG_FRENO }, 429);
    return r;
  }
};

// ================= LÍMITE DE INTENTOS (v181) =================
// Tras 10 contraseñas incorrectas en un minuto desde la misma conexión, esa conexión queda
// bloqueada 15 minutos en todas las rutas que piden contraseña (también con la correcta:
// si no, se podría seguir probando). Los aciertos no cuentan.
// FRENO → limitador de Cloudflare (no gasta la cuota del almacén). Sin él, no se limita.
const MSG_FRENO = "Demasiados intentos con una contraseña incorrecta. Espera 15 minutos y vuelve a intentarlo.";
const FRENO_MINUTOS = 15;
const RUTAS_SIN_FRENO = { "/estado": 1, "/calendario.ics": 1 };     // sin contraseña de valor: no se vigilan ni se bloquean
const BLOQUEOS = new Map();                                          // conexión → hasta cuándo (memoria del servidor)
const conexionDe = (request) => request.headers.get("CF-Connecting-IP") || "desconocida";
function bloqueado(request) {
  const ip = conexionDe(request), hasta = BLOQUEOS.get(ip);
  if (!hasta) return false;
  if (hasta > Date.now()) return true;
  BLOQUEOS.delete(ip);
  return false;
}
// Anota un intento fallido. Devuelve true si con este se ha superado el límite.
async function falloClave(request, env) {
  if (!env.FRENO || !env.FRENO.limit) return false;
  try {
    const ip = conexionDe(request);
    const { success } = await env.FRENO.limit({ key: ip });
    if (success) return false;
    if (BLOQUEOS.size > 5000) BLOQUEOS.clear();
    BLOQUEOS.set(ip, Date.now() + FRENO_MINUTOS * 60000);
    return true;
  } catch (e) { return false; }
}

async function atender(request, env, ctx) {
  {
    const url = new URL(request.url);
    const ruta = url.pathname.replace(/\/+$/, "") || "/";

    try {
      // ---------- Comprobación de salud ----------
      if (request.method === "GET" && ruta === "/estado") {
        return json({ ok: true, servicio: "buzon-cuadrante" });
      }

      // ---------- El jefe de servicio descarga las pendientes ----------
      if (request.method === "GET" && ruta === "/") {
        const clave = url.searchParams.get("admin") || "";
        if (!env.CLAVE_ADMIN || clave !== env.CLAVE_ADMIN) {
          return json({ error: "Clave de administración incorrecta." }, 403);
        }
        const lista = await env.BUZON.list({ prefix: "sol:" });
        const items = [];
        for (const k of lista.keys) {
          const v = await env.BUZON.get(k.name, "json");
          if (v) items.push({ id: k.name, ...v });
        }
        // De la más antigua a la más reciente
        items.sort((a, b) => (a.recibida || "").localeCompare(b.recibida || ""));
        return json({ ok: true, total: items.length, solicitudes: items });
      }

      // ---------- Un facultativo envía una solicitud ----------
      if (request.method === "POST" && ruta === "/") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);

        if (!env.CLAVE_ENVIO || cuerpo.clave !== env.CLAVE_ENVIO) {
          return json({ error: "Clave de envío incorrecta." }, 403);
        }
        if (!cuerpo.req || typeof cuerpo.req !== "object") {
          return json({ error: "Falta el contenido de la solicitud." }, 400);
        }

        // Límite de tamaño, por prudencia
        const texto = JSON.stringify(cuerpo.req);
        if (texto.length > 20000) return json({ error: "Solicitud demasiado grande." }, 413);

        const id = "sol:" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
        const registro = {
          recibida: new Date().toISOString(),
          req: cuerpo.req,
          texto: String(cuerpo.texto || "").slice(0, 3000)
        };
        // Se conservan 60 días y luego caducan solas
        await env.BUZON.put(id, JSON.stringify(registro), { expirationTtl: 60 * 60 * 24 * 60 });
        // Aviso al coordinador: ha llegado una solicitud. No retrasa la respuesta.
        const toque = avisar(env, [PID_COORD], { t: "solicitud" });
        if (ctx && ctx.waitUntil) ctx.waitUntil(toque);
        return json({ ok: true, id });
      }

      // ---------- El jefe de servicio confirma que ya las tiene ----------
      if (request.method === "POST" && ruta === "/borrar") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_ADMIN || cuerpo.admin !== env.CLAVE_ADMIN) {
          return json({ error: "Clave de administración incorrecta." }, 403);
        }
        const ids = Array.isArray(cuerpo.ids) ? cuerpo.ids.slice(0, 200) : [];
        for (const id of ids) {
          if (typeof id === "string" && id.startsWith("sol:")) await env.BUZON.delete(id);
        }
        return json({ ok: true, borradas: ids.length });
      }

      // ---------- Calendario suscrito (se actualiza solo) ----------
      if (request.method === "GET" && ruta === "/calendario.ics") {
        const pid = url.searchParams.get("pid") || "";
        const clave = url.searchParams.get("k") || "";
        if (env.CLAVE_CALENDARIO && clave !== env.CLAVE_CALENDARIO) {
          return new Response("Clave incorrecta", { status: 403, headers: CORS });
        }
        if (!pid) return new Response("Falta el facultativo", { status: 400, headers: CORS });

        const owner = env.GH_OWNER, repo = env.GH_REPO, rama = env.GH_BRANCH || "main";
        if (!owner || !repo) return new Response("Destino no configurado", { status: 500, headers: CORS });

        const crudo = "https://raw.githubusercontent.com/" + owner + "/" + repo + "/" + rama + "/data.json?t=" + Date.now();
        const r = soloPrivado(env) ? await leerDatosTexto(env) : await fetch(crudo, { cf: { cacheTtl: 60 } });      // v248
        if (!r.ok) return new Response("No se ha podido leer el cuadrante", { status: 502, headers: CORS });
        const datos = await r.json().catch(() => null);
        if (!datos) return new Response("Cuadrante ilegible", { status: 502, headers: CORS });

        // Ventana móvil en torno a HOY: dos meses atrás y doce por delante.
        // Antes se tomaba solo el año publicado, que cambia según el mes que el
        // coordinador tenga abierto; al cruzar de año se perdían meses.
        const hoy = new Date();
        const meses = [];
        for (let i = -2; i <= 12; i++) {
          const f = new Date(hoy.getFullYear(), hoy.getMonth() + i, 1);
          meses.push([f.getFullYear(), f.getMonth()]);
        }
        const ics = construirICS(datos, pid, meses);
        if (!ics) return new Response("Facultativo no encontrado", { status: 404, headers: CORS });

        return new Response(ics, {
          headers: {
            "Content-Type": "text/calendar; charset=utf-8",
            "Cache-Control": "public, max-age=1800",
            "Access-Control-Allow-Origin": "*"
          }
        });
      }

      // ---------- Comprobar si una contraseña sirve para publicar ----------
      // Lo usa la aplicación al entrar en modo edición, para no tener que pedirla aparte.
      if (request.method === "POST" && ruta === "/verificar") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        const vale = !!env.CLAVE_PUBLICAR && cuerpo.clave === env.CLAVE_PUBLICAR;
        if (!vale && (await falloClave(request, env))) return json({ error: MSG_FRENO }, 429);
        return json({ ok: true, valida: vale });
      }

      // ---------- Copias de seguridad guardadas en el servidor ----------
      if (request.method === "POST" && ruta === "/copia") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_PUBLICAR || cuerpo.clave !== env.CLAVE_PUBLICAR) {
          return json({ error: "Contraseña incorrecta." }, 403);
        }
        if (!cuerpo.datos) return json({ error: "Faltan los datos." }, 400);
        const sello = new Date().toISOString().replace(/[:.]/g, "-");
        const id = "copia:" + sello;
        const texto = JSON.stringify(cuerpo.datos);
        if (texto.length > 3000000) return json({ error: "Copia demasiado grande." }, 413);
        // Se conservan 180 días
        await env.BUZON.put(id, texto, { expirationTtl: 60 * 60 * 24 * 180 });
        await env.BUZON.put("copia-info:" + sello, JSON.stringify({
          fecha: new Date().toISOString(),
          nota: String(cuerpo.nota || "").slice(0, 200),
          bytes: texto.length
        }), { expirationTtl: 60 * 60 * 24 * 180 });
        return json({ ok: true, id: id, bytes: texto.length });
      }

      // Listado de copias guardadas
      if (request.method === "GET" && ruta === "/copias") {
        const clave = url.searchParams.get("clave") || "";
        if (!env.CLAVE_PUBLICAR || clave !== env.CLAVE_PUBLICAR) {
          return json({ error: "Contraseña incorrecta." }, 403);
        }
        const lista = await env.BUZON.list({ prefix: "copia-info:" });
        const copias = [];
        for (const k of lista.keys) {
          const v = await env.BUZON.get(k.name, "json");
          if (v) copias.push({ id: "copia:" + k.name.slice("copia-info:".length), ...v });
        }
        copias.sort((a, b) => (b.fecha || "").localeCompare(a.fecha || ""));
        return json({ ok: true, total: copias.length, copias: copias.slice(0, 60) });
      }

      // Descargar una copia concreta
      if (request.method === "GET" && ruta === "/copia") {
        const clave = url.searchParams.get("clave") || "";
        const id = url.searchParams.get("id") || "";
        if (!env.CLAVE_PUBLICAR || clave !== env.CLAVE_PUBLICAR) {
          return json({ error: "Contraseña incorrecta." }, 403);
        }
        if (!id.startsWith("copia:")) return json({ error: "Identificador no válido." }, 400);
        const datos = await env.BUZON.get(id);
        if (!datos) return json({ error: "No se encuentra esa copia." }, 404);
        return new Response(datos, {
          headers: { "Content-Type": "application/json; charset=utf-8", ...CORS }
        });
      }

      // ---------- Los administrativos ponen o quitan consultas de Tráfico ----------
      // Solo pueden tocar códigos de tráfico y nunca sobrescriben nada.
      if (request.method === "POST" && ruta === "/trafico") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_ADMVO || cuerpo.clave !== env.CLAVE_ADMVO) {
          return json({ error: "Contraseña de administrativo incorrecta." }, 403);
        }
        if (!env.GITHUB_TOKEN || !env.GH_OWNER || !env.GH_REPO) {
          return json({ error: "El servidor no tiene configurado el destino en GitHub." }, 500);
        }
        const pid = String(cuerpo.pid || "");
        const fecha = String(cuerpo.fecha || "");
        const slot = String(cuerpo.slot || "");
        const code = String(cuerpo.code || "");
        const quitar = cuerpo.quitar === true;
        const hora = String(cuerpo.hora || "");

        if (!pid || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return json({ error: "Faltan datos." }, 400);
        if (slot !== "m" && slot !== "t") return json({ error: "Turno no válido." }, 400);
        // Solo códigos de tráfico
        const esTrafico = (c) => /^TFM[123]$/.test(c) || /^TFT[123]$/.test(c);
        if (!quitar && !esTrafico(code)) return json({ error: "Solo se pueden poner consultas de Tráfico." }, 400);
        if (!quitar && slot === "m" && !/^TFM[123]$/.test(code)) return json({ error: "Ese código no es de mañana." }, 400);
        if (!quitar && slot === "t" && !/^TFT[123]$/.test(code)) return json({ error: "Ese código no es de tarde." }, 400);

        // Ni fin de semana ni festivo
        const dow = new Date(fecha + "T12:00:00Z").getUTCDay();
        if (dow === 0 || dow === 6) return json({ error: "Ese día es fin de semana." }, 400);

        const res = await editarCuadrante(env,
          "Administrativo: " + (quitar ? "quita" : "pone") + " tráfico " + fecha,
          (datos) => {
            if ((datos.holidays || []).some(h => h.date === fecha)) return { error: "Ese día es festivo.", status: 400 };
            const persona = (datos.physicians || []).find(x => x.id === pid);
            if (!persona) return { error: "No se encuentra al facultativo.", status: 404 };
            datos.assignments = datos.assignments || {};
            const k = pid + "|" + fecha;
            const celda = datos.assignments[k] || { m: null, t: null, f: null };
            const antesTxt = regCeldaTxt(datos.assignments[k]);          // v201: para el registro de cambios
            if (quitar) {
              if (!esTrafico(celda[slot] || "")) return { error: "Ahí no hay una consulta de Tráfico.", status: 400 };
              const quitado = celda[slot];
              celda[slot] = null;
              if (!celda.m && !celda.t && !celda.f) delete datos.assignments[k];
              else datos.assignments[k] = celda;
              if (datos.traficoHoras) delete datos.traficoHoras[pid + "|" + fecha + "|" + slot];
              datos.avisosTrafico = (datos.avisosTrafico || []).concat([{
                at: new Date().toISOString(), accion: "quitar", por: "administración",
                phys: persona.name, fecha, slot, code: quitado, visto: false
              }]);
            } else {
              if (celda.f) return { error: "Ese día tiene " + celda.f + " asignado.", status: 409 };
              if (celda[slot]) return { error: "Ese turno ya está ocupado con " + celda[slot] + ".", status: 409 };
              const repetida = (datos.physicians || []).some(q => {
                if (q.id === pid) return false;
                const x = datos.assignments[q.id + "|" + fecha];
                return x && x[slot] === code;
              });
              if (repetida) return { error: "La consulta " + code + " ya la tiene otro compañero ese día.", status: 409 };
              // Los tráficos de mañana ocupan despacho físico
              if (slot === "m") {
                const tope = (datos.settings && datos.settings.maxMorning) || 8;
                const sinDespacho = ["RXINT", "ADM", "ADMT"];
                let ocupadas = 0;
                (datos.physicians || []).forEach(q => {
                  const x = datos.assignments[q.id + "|" + fecha];
                  if (x && x.m && sinDespacho.indexOf(x.m) < 0) ocupadas++;
                });
                if (ocupadas >= tope) {
                  return { error: "Ese día ya están ocupados los " + tope + " despachos de mañana.", status: 409 };
                }
              }
              celda[slot] = code;
              datos.assignments[k] = { m: celda.m || null, t: celda.t || null, f: null };
              if (hora) {
                datos.traficoHoras = datos.traficoHoras || {};
                datos.traficoHoras[pid + "|" + fecha + "|" + slot] = hora;
              }
              datos.avisosTrafico = (datos.avisosTrafico || []).concat([{
                at: new Date().toISOString(), accion: "poner", por: "administración",
                phys: persona.name, fecha, slot, code, hora, visto: false
              }]);
            }
            if (datos.avisosTrafico && datos.avisosTrafico.length > 100) {
              datos.avisosTrafico = datos.avisosTrafico.slice(-100);
            }
            regAnotarServidor(datos, quitar ? "tráfico quitado" : "tráfico puesto" + (hora ? " a las " + hora : ""), [{ k: k, a: antesTxt, d: regCeldaTxt(datos.assignments[k]) }]);
            return {};
          });
        if (res.error) return json({ error: res.error }, res.status || 502);
        // v179: administración ha puesto o quitado un tráfico → aviso al facultativo y al coordinador
        const toqueTf = avisar(env, [pid, PID_COORD], { t: "trafico", accion: quitar ? "quitar" : "poner", pid: pid, fecha: fecha });
        if (ctx && ctx.waitUntil) ctx.waitUntil(toqueTf);
        return json({ ok: true });
      }

      // ---------- Los administrativos marcan un cambio como reajustado ----------
      // Solo tocan ese indicador: el resto del cuadrante queda intacto.
      if (request.method === "POST" && ruta === "/ejecutado") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_ADMVO || cuerpo.clave !== env.CLAVE_ADMVO) {
          return json({ error: "Contraseña de administrativo incorrecta." }, 403);
        }
        if (!env.GITHUB_TOKEN || !env.GH_OWNER || !env.GH_REPO) {
          return json({ error: "El servidor no tiene configurado el destino en GitHub." }, 500);
        }
        const mk = String(cuerpo.mk || ""), id = String(cuerpo.id || "");
        if (!mk || !id) return json({ error: "Faltan datos del cambio." }, 400);

        let afectados = {};
        const res = await editarCuadrante(env,
          "Administrativo: cambio " + (cuerpo.valor === false ? "pendiente" : "reajustado"),
          (datos) => {
            const lista = (datos.cambiosAdm || {})[mk] || [];
            const c = lista.find(x => x && x.id === id);
            if (!c) return { error: "No se encuentra ese cambio.", status: 404 };
            afectados = {};
            (c.celdas || []).concat(c.previas || []).forEach(x => { if (x && x.k) afectados[String(x.k).split("|")[0]] = 1; });
            if (cuerpo.valor === false) {
              // Se deshace: el cuadrante vuelve a como estaba y queda de nuevo en espera
              delete c.ejecutado; delete c.ejecutadoAt;
              if (Array.isArray(c.previas)) {
                datos.assignments = datos.assignments || {};
                c.previas.forEach(x => {
                  if (x && x.k) { if (x.valor) datos.assignments[x.k] = x.valor; else delete datos.assignments[x.k]; }
                });
                c.pendiente = true;
              }
            } else {
              // Si ya constaba como hecho, no se repite
              if (c.ejecutado) return { sinCambios: true };
              if (c.pendiente && Array.isArray(c.celdas)) {
                datos.assignments = datos.assignments || {};
                // No se ejecuta si dejara algún día por encima del tope de despachos
                const errTope = excesoTopeServidor(datos, c.celdas);
                if (errTope) return { error: errTope, status: 409 };
                c.celdas.forEach(x => {
                  if (x && x.k) { if (x.valor) datos.assignments[x.k] = x.valor; else delete datos.assignments[x.k]; }
                });
                delete c.pendiente;
              }
              c.ejecutado = true; c.ejecutadoAt = new Date().toISOString();
            }
            // v201: registro de cambios (lo que había antes y lo que queda, celda a celda)
            const pre = {}, pos = {};
            (c.previas || []).forEach((x) => { if (x && x.k) pre[x.k] = regCeldaTxt(x.valor); });
            (c.celdas || []).forEach((x) => { if (x && x.k) pos[x.k] = regCeldaTxt(x.valor); });
            const ks = Object.keys(Object.assign({}, pre, pos)).sort();
            regAnotarServidor(datos, cuerpo.valor === false ? "reajuste deshecho por administración (el cambio vuelve a quedar en espera)" : "cambio reajustado por administración",
              ks.map((k) => cuerpo.valor === false ? { k: k, a: pos[k] || "", d: pre[k] || "" } : { k: k, a: pre[k] || "", d: pos[k] || "" }));
            return {};
          });
        if (res.error) return json({ error: res.error }, res.status || 502);
        // v179: administración ha reajustado el cambio → ya está aplicado: aviso a los facultativos afectados y al coordinador
        if (cuerpo.valor !== false) {
          const toqueEj = avisar(env, Object.keys(afectados).filter(pidAvisable).concat([PID_COORD]), { t: "reajuste" });
          if (ctx && ctx.waitUntil) ctx.waitUntil(toqueEj);
        }
        return json({ ok: true, ejecutado: cuerpo.valor !== false });
      }

      // ---------- Avisos: un dispositivo se apunta o se borra ----------
      if (request.method === "POST" && (ruta === "/suscribir" || ruta === "/desuscribir")) {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        const pid = String(cuerpo.pid || "");
        const endpoint = String((cuerpo.sub && cuerpo.sub.endpoint) || cuerpo.endpoint || "");
        if (!(pid === PID_COORD || pid === PID_ADMVO || /^[a-z0-9]{4,16}$/.test(pid))) return json({ error: "Destinatario no válido." }, 400);
        if (!endpointValido(endpoint) || endpoint.length > 1000) return json({ error: "Dispositivo no válido." }, 400);
        const clave = "push:" + pid + ":" + (await huella(endpoint));
        if (ruta === "/desuscribir") {
          await env.BUZON.delete(clave);
          return json({ ok: true });
        }
        // Los avisos del coordinador y de administración solo los recibe quien tiene su contraseña
        if (pid === PID_COORD && (!env.CLAVE_PUBLICAR || cuerpo.clave !== env.CLAVE_PUBLICAR)) return json({ error: "Contraseña incorrecta." }, 403);
        if (pid === PID_ADMVO && (!env.CLAVE_ADMVO || cuerpo.clave !== env.CLAVE_ADMVO)) return json({ error: "Contraseña incorrecta." }, 403);
        if (!env.VAPID_PRIVADA) return json({ error: "El servidor no tiene configurados los avisos." }, 500);
        const ya = await env.BUZON.list({ prefix: "push:" + pid + ":" });
        if (ya.keys.length >= MAX_DISPOSITIVOS && !ya.keys.some((k) => k.name === clave)) {
          return json({ error: "Ya hay demasiados dispositivos con avisos para esa persona." }, 409);
        }
        await env.BUZON.put(clave, JSON.stringify({ endpoint: endpoint, pid: pid, alta: new Date().toISOString() }));
        return json({ ok: true, horario: "lunes a viernes, 9:00–15:00" });
      }

      // ---------- Peticiones de los repartos de puentes, SS y Feria (v183) ----------
      // Las preferencias NO van al cuadrante publicado: se guardan aquí, por reparto y persona,
      // con todas sus versiones (la vigente y las sustituidas, con quién y cuándo).
      //   GET  /peticion?reparto=&pid=&clave=    → las versiones de esa persona (clave de envío o de administración)
      //   POST /peticion {clave, reparto, pid, opciones, por} → nueva versión (con la de envío, solo si está abierto)
      //   GET  /peticiones?reparto=&admin=       → todas (solo el coordinador)
      //   POST /peticiones-estado {admin, reparto, estado}   → abre o cierra la recepción
      //   GET  /peticiones-estado?reparto=       → abierto / cerrado
      //   Custodia de hijos (v192): reparto «custodia-AAAA-MM», una opción como mucho (el viernes
      //   de un fin de semana cuyo sábado cae en ese mes); abierto salvo que el coordinador lo cierre
      //   (al generar el mes) y solo para quien él haya marcado en la lista `custodia-lista`.
      if (ruta === "/peticion" || ruta === "/peticiones" || ruta === "/peticiones-estado") {
        const REP = /^[a-z0-9-]{3,40}$/, PID = /^([a-z0-9]{4,16}|__ext__)$/, OPC = /^[a-z0-9-]{1,40}$/;
        const esAdmin = (c) => !!env.CLAVE_ADMIN && c === env.CLAVE_ADMIN;
        const esEnvio = (c) => !!env.CLAVE_ENVIO && c === env.CLAVE_ENVIO;
        const esCust = (r) => CUST_REP.test(r);
        const estadoDe = async (r) => (await env.BUZON.get("pet-estado:" + r)) || (esCust(r) ? "abierto" : "cerrado");
        if (request.method === "GET") {
          const reparto = url.searchParams.get("reparto") || "";
          if (!REP.test(reparto)) return json({ error: "Reparto no válido." }, 400);
          if (ruta === "/peticiones-estado") return json({ ok: true, estado: await estadoDe(reparto) });
          if (ruta === "/peticiones") {
            if (!esAdmin(url.searchParams.get("admin") || "")) return json({ error: "Clave de administración incorrecta." }, 403);
            const lista = await env.BUZON.list({ prefix: "pet:" + reparto + ":" });
            const todas = {};
            for (const k of lista.keys) todas[k.name.slice(("pet:" + reparto + ":").length)] = (await env.BUZON.get(k.name, "json")) || [];
            return json({ ok: true, peticiones: todas });
          }
          const clave = url.searchParams.get("clave") || "", pid = url.searchParams.get("pid") || "";
          if (!esEnvio(clave) && !esAdmin(clave)) return json({ error: "Clave incorrecta." }, 403);
          if (!PID.test(pid)) return json({ error: "Persona no válida." }, 400);
          return json({ ok: true, versiones: (await env.BUZON.get("pet:" + reparto + ":" + pid, "json")) || [] });
        }
        if (request.method === "POST") {
          const cuerpo = await request.json().catch(() => null);
          if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
          const reparto = String(cuerpo.reparto || "");
          if (!REP.test(reparto)) return json({ error: "Reparto no válido." }, 400);
          if (ruta === "/peticiones-estado") {
            if (!esAdmin(cuerpo.admin)) return json({ error: "Clave de administración incorrecta." }, 403);
            const estado = cuerpo.estado === "abierto" ? "abierto" : "cerrado";
            await env.BUZON.put("pet-estado:" + reparto, estado);
            return json({ ok: true, estado: estado });
          }
          if (ruta === "/peticion") {
            const admin = esAdmin(cuerpo.clave);
            if (!admin && !esEnvio(cuerpo.clave)) return json({ error: "Clave incorrecta." }, 403);
            const pid = String(cuerpo.pid || "");
            if (!PID.test(pid)) return json({ error: "Persona no válida." }, 400);
            const opciones = Array.isArray(cuerpo.opciones) ? cuerpo.opciones.map(String) : null;
            if (!opciones || opciones.length > 40 || opciones.some((o) => !OPC.test(o)) || new Set(opciones).size !== opciones.length) {
              return json({ error: "Lista de preferencias no válida." }, 400);
            }
            if (esCust(reparto)) {
              if (opciones.length > 1 || (opciones.length && !viernesCustodiaValido(reparto, opciones[0]))) return json({ error: "Elige un único fin de semana de ese mes." }, 400);
              if (!admin && ((await env.BUZON.get("custodia-lista", "json")) || []).indexOf(pid) < 0) return json({ error: "Esta opción no está activada para ti." }, 403);
              if (!admin && (await estadoDe(reparto)) !== "abierto") return json({ error: "Ese mes ya está generado: para cambiarlo, habla con el coordinador." }, 409);
            }
            else if (!admin && (await env.BUZON.get("pet-estado:" + reparto)) !== "abierto") {
              return json({ error: "La recepción de solicitudes de este reparto está cerrada." }, 409);
            }
            const clave = "pet:" + reparto + ":" + pid;
            const versiones = (await env.BUZON.get(clave, "json")) || [];
            const ahora = new Date().toISOString();
            versiones.forEach((v) => { if (v.vigente) { v.vigente = false; v.sustituida = ahora; } });
            versiones.push({ at: ahora, por: String(cuerpo.por || "").slice(0, 60) || (admin ? "coordinador" : ""), opciones: opciones, vigente: true });
            await env.BUZON.put(clave, JSON.stringify(versiones.slice(-50)));
            return json({ ok: true, version: versiones.length });
          }
        }
        return json({ error: "Ruta no encontrada." }, 404);
      }

      // ---------- Custodia de hijos (v192): quién tiene activada la opción ----------
      //   GET  /custodia?admin=            → {pids} (solo el coordinador)
      //   GET  /custodia?pid=&clave=       → {activo} (clave de envío: cada uno pregunta por sí mismo)
      //   POST /custodia {admin, pid, activo}
      if (ruta === "/custodia") {
        const PIDC = /^[a-z0-9]{4,16}$/;
        const lista = (await env.BUZON.get("custodia-lista", "json")) || [];
        if (request.method === "GET") {
          const admin = url.searchParams.get("admin") || "";
          if (admin) {
            if (!env.CLAVE_ADMIN || admin !== env.CLAVE_ADMIN) return json({ error: "Clave de administración incorrecta." }, 403);
            const recs = {};
            for (const k of (await env.BUZON.list({ prefix: "cust-rec:" })).keys) recs[k.name.slice(9)] = (await env.BUZON.get(k.name, "json")) || [];
            return json({ ok: true, pids: lista, recordatorios: recs });
          }
          const clave = url.searchParams.get("clave") || "", pid = url.searchParams.get("pid") || "";
          if (!(env.CLAVE_ENVIO && clave === env.CLAVE_ENVIO)) return json({ error: "Clave incorrecta." }, 403);
          if (!PIDC.test(pid)) return json({ error: "Persona no válida." }, 400);
          const activo = lista.indexOf(pid) >= 0;
          // v199: último recordatorio que le ha mandado el coordinador, si aún no ha marcado ese mes y sigue abierto
          let recordatorio = null;
          const ra = activo ? await env.BUZON.get("cust-aviso:" + pid, "json") : null;
          if (ra && ra.mes) {
            const rp = "custodia-" + ra.mes;
            const abierto = ((await env.BUZON.get("pet-estado:" + rp)) || "abierto") === "abierto";
            const vers = (await env.BUZON.get("pet:" + rp + ":" + pid, "json")) || [];
            const vig = vers.filter((v) => v && v.vigente); const marcado = vig.length && (vig[vig.length - 1].opciones || []).length;
            if (abierto && !marcado) recordatorio = ra;
          }
          return json({ ok: true, activo: activo, recordatorio: recordatorio });
        }
        if (request.method === "POST") {
          const cuerpo = await request.json().catch(() => null);
          if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
          if (!env.CLAVE_ADMIN || cuerpo.admin !== env.CLAVE_ADMIN) return json({ error: "Clave de administración incorrecta." }, 403);
          const pid = String(cuerpo.pid || "");
          if (!PIDC.test(pid)) return json({ error: "Persona no válida." }, 400);
          const nueva = lista.filter((x) => x !== pid);
          if (cuerpo.activo) nueva.push(pid);
          await env.BUZON.put("custodia-lista", JSON.stringify(nueva.slice(0, 60)));
          return json({ ok: true, pids: nueva });
        }
        return json({ error: "Ruta no encontrada." }, 404);
      }

      // ---------- Recordatorio de custodia (v199, solo el coordinador) ----------
      //   POST /custodia-recordar {admin, mes:"AAAA-MM"} → avisa SOLO a quien tiene la custodia activada
      //   y aún no ha marcado su fin de semana de ese mes. La lista de destinatarios no sale del servidor.
      if (request.method === "POST" && ruta === "/custodia-recordar") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_ADMIN || cuerpo.admin !== env.CLAVE_ADMIN) return json({ error: "Clave de administración incorrecta." }, 403);
        const mes = String(cuerpo.mes || "");
        if (!CUST_REP.test("custodia-" + mes)) return json({ error: "Mes no válido." }, 400);
        const rp = "custodia-" + mes;
        if (((await env.BUZON.get("pet-estado:" + rp)) || "abierto") !== "abierto") return json({ error: "Ese mes ya está cerrado (generado): no se puede recordar." }, 409);
        const lista = (await env.BUZON.get("custodia-lista", "json")) || [];
        const faltan = [];
        for (const pid of lista) {
          const vers = (await env.BUZON.get("pet:" + rp + ":" + pid, "json")) || [];
          const vig = vers.filter((v) => v && v.vigente);
          if (!(vig.length && (vig[vig.length - 1].opciones || []).length)) faltan.push(pid);
        }
        const ahora = new Date().toISOString();
        if (faltan.length) {
          for (const pid of faltan) await env.BUZON.put("cust-aviso:" + pid, JSON.stringify({ mes: mes, at: ahora }), { expirationTtl: 60 * 60 * 24 * 45 });
          const t = avisar(env, faltan, { t: "custodia", mes: mes });
          if (ctx && ctx.waitUntil) ctx.waitUntil(t); else await t;
          const hist = ((await env.BUZON.get("cust-rec:" + mes, "json")) || []).concat([{ at: ahora, n: faltan.length }]).slice(-10);
          await env.BUZON.put("cust-rec:" + mes, JSON.stringify(hist), { expirationTtl: 60 * 60 * 24 * 150 });
        }
        return json({ ok: true, enviados: faltan.length, pids: faltan });
      }

      // ---------- Respuestas a un recordatorio (v187): «están bien» / «falta o sobra alguno» ----------
      //   POST /respuesta {clave (envío), rec, pid, estado, texto, por} · GET /respuestas?rec=&admin=
      if (ruta === "/respuesta" || ruta === "/respuestas") {
        const REC = /^r[a-z0-9]{3,24}$/, PIDR = /^[a-z0-9]{4,16}$/;
        if (request.method === "POST" && ruta === "/respuesta") {
          const cuerpo = await request.json().catch(() => null);
          if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
          const okClave = (env.CLAVE_ENVIO && cuerpo.clave === env.CLAVE_ENVIO) || (env.CLAVE_ADMIN && cuerpo.clave === env.CLAVE_ADMIN);
          if (!okClave) return json({ error: "Clave incorrecta." }, 403);
          const rec = String(cuerpo.rec || ""), pid = String(cuerpo.pid || "");
          if (!REC.test(rec) || !PIDR.test(pid)) return json({ error: "Datos no válidos." }, 400);
          const estado = cuerpo.estado === "bien" ? "bien" : "revisar";
          await env.BUZON.put("resp:" + rec + ":" + pid, JSON.stringify({ at: new Date().toISOString(), estado: estado,
            texto: String(cuerpo.texto || "").slice(0, 300), por: String(cuerpo.por || "").slice(0, 60) }), { expirationTtl: 60 * 60 * 24 * 120 });
          return json({ ok: true });
        }
        if (request.method === "GET" && ruta === "/respuestas") {
          if (!env.CLAVE_ADMIN || (url.searchParams.get("admin") || "") !== env.CLAVE_ADMIN) return json({ error: "Clave de administración incorrecta." }, 403);
          const rec = url.searchParams.get("rec") || "";
          if (!REC.test(rec)) return json({ error: "Recordatorio no válido." }, 400);
          const lista = await env.BUZON.list({ prefix: "resp:" + rec + ":" });
          const out = {};
          for (const k of lista.keys) out[k.name.split(":")[2]] = await env.BUZON.get(k.name, "json");
          return json({ ok: true, respuestas: out });
        }
        return json({ error: "Ruta no encontrada." }, 404);
      }

      // ---------- Quién tiene los avisos activados (v186, solo el coordinador) ----------
      if (request.method === "GET" && ruta === "/suscritos") {
        if (!env.CLAVE_ADMIN || (url.searchParams.get("admin") || "") !== env.CLAVE_ADMIN) return json({ error: "Clave de administración incorrecta." }, 403);
        const lista = await env.BUZON.list({ prefix: "push:" });
        const cuenta = {};
        lista.keys.forEach((k) => { const pid = k.name.split(":")[1]; if (pid) cuenta[pid] = (cuenta[pid] || 0) + 1; });
        return json({ ok: true, suscritos: cuenta });
      }

      // ---------- Avisos agrupados tras una tanda de cambios del coordinador (v180) ----------
      if (request.method === "POST" && ruta === "/avisar") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_PUBLICAR || cuerpo.clave !== env.CLAVE_PUBLICAR) return json({ error: "Contraseña incorrecta." }, 403);
        const lista = Array.isArray(cuerpo.avisar) ? cuerpo.avisar.filter(pidAvisable).slice(0, 40) : [];
        if (lista.length) { const t = avisar(env, lista); if (ctx && ctx.waitUntil) ctx.waitUntil(t); }
        return json({ ok: true, avisados: lista.length });
      }

      // ---------- El cuadrante publicado, al instante (v191, solo el coordinador) ----------
      // raw.githubusercontent tarda minutos en servir la versión nueva; la API de GitHub no.
      // Lo usa la app del coordinador para juntar sus cambios con los de administración.
      // v202: también con la clave de envío (compañeros) o la de administración. Se sirve del
      // repositorio privado si su copia está al día; si no, del público (que de momento manda).
      if (request.method === "GET" && ruta === "/datos") {
        const cl = url.searchParams.get("clave") || "";
        if (!cl || ![env.CLAVE_PUBLICAR, env.CLAVE_ENVIO, env.CLAVE_ADMVO].some((c) => c && c === cl)) return json({ error: "Contraseña incorrecta." }, 403);
        if (!env.GITHUB_TOKEN || !env.GH_OWNER || !env.GH_REPO) return json({ error: "El servidor no tiene configurado el destino en GitHub." }, 500);
        // v202: quién lee ya con su clave (una anotación cada 6 h por persona, para no gastar escrituras)
        const pidL = url.searchParams.get("pid") || "";
        if (/^([a-z0-9]{4,16}|__admvo__)$/.test(pidL) && (cl === env.CLAVE_ENVIO || cl === env.CLAVE_ADMVO)) {
          // v248: versión de la app con que lee (para saber cuándo todos tienen la que ya no usa el archivo público)
          const verL = (url.searchParams.get("v") || "").slice(0, 8);
          if (/^v\d{3,4}$/.test(verL) && VER_MEM[pidL] !== verL) { VER_MEM[pidL] = verL; if ((await env.BUZON.get("ver:" + pidL)) !== verL) await env.BUZON.put("ver:" + pidL, verL, { expirationTtl: 60 * 60 * 24 * 60 }); }
          const ahoraL = Date.now();
          if (!LECT_MEM[pidL] || ahoraL - LECT_MEM[pidL] > 6 * 3600e3) {
            LECT_MEM[pidL] = ahoraL;
            const prev = await env.BUZON.get("lect:" + pidL);
            if (!prev || ahoraL - Date.parse(prev) > 6 * 3600e3) await env.BUZON.put("lect:" + pidL, new Date(ahoraL).toISOString(), { expirationTtl: 60 * 60 * 24 * 60 });
          }
        }
        let repoLee = repoDatos(env);                                      // v248: con solo privado, siempre el privado
        if (env.GH_REPO_DATOS && !soloPrivado(env)) { const esp = (await env.BUZON.get("espejo", "json")) || {}; const ult = await env.BUZON.get("pub-ultima"); if (esp.datos && ult && esp.datos === ult) repoLee = env.GH_REPO_DATOS; }
        const r = await fetch("https://api.github.com/repos/" + env.GH_OWNER + "/" + repoLee + "/contents/data.json?ref=" + encodeURIComponent(env.GH_BRANCH || "main") + "&t=" + Date.now(), {
          headers: { "Authorization": "Bearer " + env.GITHUB_TOKEN, "Accept": "application/vnd.github.raw", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "buzon-cuadrante" } });
        if (!r.ok) return json({ error: "No se ha podido leer el cuadrante (" + r.status + ")." }, 502);
        return new Response(await r.text(), { headers: { "Content-Type": "application/json; charset=utf-8", ...CORS } });
      }

      // ---------- Clave de la copia cifrada de reserva (v246) ----------
      // Se da a quien tiene clave de lectura (coordinador, compañeros, administración). Cada dispositivo la pide una vez.
      if (request.method === "GET" && ruta === "/clave-copia") {
        const cl = url.searchParams.get("clave") || "";
        if (!cl || ![env.CLAVE_PUBLICAR, env.CLAVE_ENVIO, env.CLAVE_ADMVO].some((c) => c && c === cl)) return json({ error: "Contraseña incorrecta." }, 403);
        const pidC = url.searchParams.get("pid") || "";        // quién la tiene ya (para la tarjeta del coordinador)
        if (/^([a-z0-9]{4,16}|__admvo__)$/.test(pidC)) await env.BUZON.put("ccop:" + pidC, new Date().toISOString());     // v247: también el coordinador (su clave ya se ha comprobado arriba)
        return json({ ok: true, k: await claveCopia(env), archivo: ARCHIVO_CIFRADO });
      }

      // ---------- Quién lee ya los datos con su clave (v202, solo el coordinador) ----------
      if (request.method === "GET" && ruta === "/lectores") {
        if (!env.CLAVE_ADMIN || (url.searchParams.get("admin") || "") !== env.CLAVE_ADMIN) return json({ error: "Clave de administración incorrecta." }, 403);
        const out = {};
        for (const k of (await env.BUZON.list({ prefix: "lect:" })).keys) out[k.name.slice(5)] = await env.BUZON.get(k.name);
        const version = {};                                     // v248: versión de la app con que lee cada uno
        for (const k of (await env.BUZON.list({ prefix: "ver:" })).keys) version[k.name.slice(4)] = await env.BUZON.get(k.name);
        const copia = {};                                       // v246: quién tiene ya la clave de la copia cifrada
        for (const k of (await env.BUZON.list({ prefix: "ccop:" })).keys) copia[k.name.slice(5)] = 1;
        return json({ ok: true, lectores: out, copia, version });
      }

      // ---------- Un mes del archivo, con clave (v202) ----------
      if (request.method === "GET" && ruta === "/archivo") {
        const cl = url.searchParams.get("clave") || "", mes = url.searchParams.get("mes") || "";
        if (!cl || ![env.CLAVE_PUBLICAR, env.CLAVE_ENVIO, env.CLAVE_ADMVO].some((c) => c && c === cl)) return json({ error: "Contraseña incorrecta." }, 403);
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return json({ error: "Mes no válido." }, 400);
        if (!env.GITHUB_TOKEN || !env.GH_OWNER) return json({ error: "El servidor no tiene configurado el destino en GitHub." }, 500);
        const leer = (repo) => fetch("https://api.github.com/repos/" + env.GH_OWNER + "/" + repo + "/contents/archivo/" + mes + ".json?ref=" + encodeURIComponent(env.GH_BRANCH || "main"), {
          headers: { "Authorization": "Bearer " + env.GITHUB_TOKEN, "Accept": "application/vnd.github.raw", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "buzon-cuadrante" } });
        let r = env.GH_REPO_DATOS ? await leer(env.GH_REPO_DATOS) : null;
        if ((!r || !r.ok) && env.GH_REPO && !soloPrivado(env)) r = await leer(env.GH_REPO);      // v248: con solo privado, nunca del público
        if (r.status === 404) return json({ ok: true, datos: null });
        if (!r.ok) return json({ error: "No se ha podido leer el archivo (" + r.status + ")." }, 502);
        return new Response('{"ok":true,"datos":' + (await r.text()) + '}', { headers: { "Content-Type": "application/json; charset=utf-8", ...CORS } });
      }

      // ---------- Motivos de los últimos avisos (v190): solo el tipo, sin datos personales ----------
      if (request.method === "GET" && ruta === "/motivos") {
        const pid = url.searchParams.get("pid") || "";
        if (pid !== PID_COORD && pid !== PID_ADMVO) {
          // v199: un compañero solo con la clave de envío (sus motivos dicen si tiene custodia)
          if (!/^[a-z0-9]{4,16}$/.test(pid)) return json({ error: "Destinatario no válido." }, 400);
          if (!env.CLAVE_ENVIO || (url.searchParams.get("clave") || "") !== env.CLAVE_ENVIO) return json({ error: "Clave incorrecta." }, 403);
        }
        return json({ ok: true, motivos: (await env.BUZON.get("mot:" + pid, "json")) || [] });
      }

      // ---------- Salud nocturna: copia y token de GitHub (v197, solo el coordinador) ----------
      if (request.method === "GET" && ruta === "/salud") {
        if (!env.CLAVE_ADMIN || (url.searchParams.get("admin") || "") !== env.CLAVE_ADMIN) return json({ error: "Clave de administración incorrecta." }, 403);
        return json({ ok: true, salud: (await env.BUZON.get("salud", "json")) || null });
      }

      // ---------- Aviso de prueba al coordinador (ignora el horario de silencio) ----------
      if (request.method === "POST" && ruta === "/aviso-prueba") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_PUBLICAR || cuerpo.clave !== env.CLAVE_PUBLICAR) return json({ error: "Contraseña incorrecta." }, 403);
        await anotarMotivo(env, [PID_COORD], { t: "prueba" });
        const r = await enviarToques(env, [PID_COORD]);
        return json({ ok: true, enviados: r.enviados || 0, caducados: r.caducados || 0, motivo: r.motivo || "" });
      }

      // ---------- Archivar un mes pasado (v174) ----------
      // Guarda en el repositorio archivo/AAAA-MM.json con lo que la aplicación retira
      // del cuadrante publicado. Solo escribe ese archivo: no toca data.json.
      if (request.method === "POST" && ruta === "/archivar") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_PUBLICAR || cuerpo.clave !== env.CLAVE_PUBLICAR) {
          return json({ error: "Contraseña de publicación incorrecta." }, 403);
        }
        if (!env.GITHUB_TOKEN || !env.GH_OWNER || !env.GH_REPO) {
          return json({ error: "El servidor no tiene configurado el destino en GitHub." }, 500);
        }
        const mes = String(cuerpo.mes || "");
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return json({ error: "Mes no válido." }, 400);
        if (!cuerpo.datos || typeof cuerpo.datos !== "object") return json({ error: "Faltan los datos del archivo." }, 400);
        const texto = JSON.stringify(cuerpo.datos);
        if (texto.length > 1500000) return json({ error: "Archivo demasiado grande." }, 413);

        const rama = env.GH_BRANCH || "main";
        const api = "https://api.github.com/repos/" + env.GH_OWNER + "/" + repoDatos(env) + "/contents/archivo/" + mes + ".json";      // v248
        const cabeceras = {
          "Authorization": "Bearer " + env.GITHUB_TOKEN,
          "Accept": "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "buzon-cuadrante"
        };
        let sha = null;
        const actual = await fetch(api + "?ref=" + encodeURIComponent(rama), { headers: cabeceras });
        if (actual.ok) {
          const a = await actual.json().catch(() => null);
          if (a && a.sha) sha = a.sha;
        } else if (actual.status !== 404) {
          return json({ error: "No se ha podido comprobar el archivo (" + actual.status + ")." }, 502);
        }
        const guardar = await fetch(api, {
          method: "PUT",
          headers: { ...cabeceras, "Content-Type": "application/json" },
          body: JSON.stringify({
            message: "Archivo del mes " + mes,
            content: btoa(bytesABinario(new TextEncoder().encode(texto))),
            branch: rama,
            ...(sha ? { sha } : {})
          })
        });
        if (!guardar.ok) {
          const err = await guardar.text().catch(() => "");
          return json({ error: "GitHub ha rechazado el archivo (" + guardar.status + "): " + err.slice(0, 200) }, 502);
        }
        if (!soloPrivado(env)) await espejoPrivado(env, "archivo/" + mes + ".json", textoB64(texto), "Archivo del mes " + mes);      // v202
        return json({ ok: true, mes: mes, bytes: texto.length });
      }

      // ---------- Publicar el cuadrante en GitHub ----------
      // El token de GitHub vive aquí, en el servidor. La aplicación solo envía
      // una contraseña, de modo que ningún dispositivo guarda el token.
      if (request.method === "POST" && ruta === "/publicar") {
        const cuerpo = await request.json().catch(() => null);
        if (!cuerpo) return json({ error: "Petición mal formada." }, 400);
        if (!env.CLAVE_PUBLICAR || cuerpo.clave !== env.CLAVE_PUBLICAR) {
          return json({ error: "Contraseña de publicación incorrecta." }, 403);
        }
        if (!env.GITHUB_TOKEN || !env.GH_OWNER || !env.GH_REPO) {
          return json({ error: "El servidor no tiene configurado el destino en GitHub." }, 500);
        }
        if (!cuerpo.data || typeof cuerpo.data !== "object") {
          return json({ error: "Faltan los datos del cuadrante." }, 400);
        }
        // v180: si alguien (administración u otro dispositivo) ha guardado después de la versión
        // sobre la que trabaja quien publica, no se pisa. Solo se salta si lo pide expresamente.
        const basePub = typeof cuerpo.base === "string" ? cuerpo.base : "";
        if (basePub && cuerpo.forzar !== true) {
          const ultima = await env.BUZON.get("pub-ultima");
          if (ultima && ultima > basePub) {
            return json({ error: "Hay una versión publicada más reciente que la de este dispositivo.", conflicto: true, publishedAt: ultima }, 409);
          }
        }
        // La fecha de publicación la pone el servidor: así todos los dispositivos comparan con el mismo reloj
        const selloPub = new Date().toISOString();
        cuerpo.data.publishedAt = selloPub;

        const rama = env.GH_BRANCH || "main";
        const api = "https://api.github.com/repos/" + env.GH_OWNER + "/" + repoDatos(env) + "/contents/data.json";      // v248
        const cabeceras = {
          "Authorization": "Bearer " + env.GITHUB_TOKEN,
          "Accept": "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "buzon-cuadrante"
        };

        // Codificar el contenido en base64, respetando tildes y eñes
        const texto = JSON.stringify(cuerpo.data);
        const contenido = btoa(bytesABinario(new TextEncoder().encode(texto)));

        // Averiguar la versión actual del archivo (GitHub la exige para sobrescribir)
        let sha = null;
        const actual = await fetch(api + "?ref=" + encodeURIComponent(rama), { headers: cabeceras });
        if (actual.ok) {
          const a = await actual.json().catch(() => null);
          if (a && a.sha) sha = a.sha;
        }

        const guardar = await fetch(api, {
          method: "PUT",
          headers: { ...cabeceras, "Content-Type": "application/json" },
          body: JSON.stringify({
            message: "Cuadrante publicado " + new Date().toISOString(),
            content: contenido,
            branch: rama,
            ...(sha ? { sha } : {})
          })
        });

        if (!guardar.ok) {
          const err = await guardar.text().catch(() => "");
          return json({ error: "GitHub ha rechazado la publicación (" + guardar.status + "): " + err.slice(0, 200) }, 502);
        }
        // v179: la aplicación indica a quién afecta lo publicado (compararlo aquí costaría demasiado cálculo)
        const destinos = Array.isArray(cuerpo.avisar) ? cuerpo.avisar.filter(pidAvisable).slice(0, 40) : [];
        if (destinos.length) {
          const toquePub = avisar(env, destinos, { t: "espera" });
          if (ctx && ctx.waitUntil) ctx.waitUntil(toquePub);
        }
        try { await env.BUZON.put("pub-ultima", selloPub); } catch (e) { /* ayuda para detectar choques */ }
        // v202: copia exacta en el repositorio privado, sin hacer esperar a quien publica
        const esp = trasGuardarDatos(env, texto, contenido, "Cuadrante publicado " + selloPub, selloPub);      // v202/v246/v248
        if (ctx && ctx.waitUntil) ctx.waitUntil(esp); else await esp;
        return json({ ok: true, publicado: selloPub, avisados: destinos.length });
      }

      return json({ error: "Ruta no encontrada." }, 404);
    } catch (e) {
      return json({ error: "Error interno: " + (e && e.message ? e.message : String(e)) }, 500);
    }
  }
}

// v150: tope de consultas físicas de mañana (RXINT, ADM y ADMT no ocupan despacho)
// Custodia (v192): el reparto de un mes y el viernes de uno de sus fines de semana (sábado dentro del mes)
const CUST_REP = /^custodia-\d{4}-(0[1-9]|1[0-2])$/;
function viernesCustodiaValido(reparto, dia) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dia || ""));
  if (!m) return false;
  const f = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (isNaN(f) || f.getUTCDay() !== 5 || f.toISOString().slice(0, 10) !== dia) return false;
  const sab = new Date(f.getTime() + 86400000).toISOString().slice(0, 7);
  return "custodia-" + sab === reparto;
}

function excesoTopeServidor(datos, celdas) {
  const SIN_DESPACHO = ["RXINT", "ADM", "ADMT"];
  const max = (datos.settings && datos.settings.maxMorning) || 8;
  const ids = new Set((datos.physicians || []).map(p => p.id));
  const contar = (vista) => {
    const n = {};
    Object.keys(vista).forEach(k => {
      const i = k.indexOf("|"); if (i < 0 || !ids.has(k.slice(0, i))) return;
      const a = vista[k];
      if (a && a.m && SIN_DESPACHO.indexOf(a.m) < 0) { const d = k.slice(i + 1); n[d] = (n[d] || 0) + 1; }
    });
    return n;
  };
  const actual = datos.assignments || {};
  const antes = contar(actual);
  const v = Object.assign({}, actual);
  celdas.forEach(x => { if (x && x.k) { if (x.valor) v[x.k] = x.valor; else delete v[x.k]; } });
  const despues = contar(v);
  const dias = Object.keys(despues).filter(d => despues[d] > max && despues[d] > (antes[d] || 0)).sort();
  if (!dias.length) return null;
  const fmt = d => d.split("-").reverse().join("/");
  return "No hay hueco físico: " + dias.map(d => "el " + fmt(d) + " ya están ocupadas las " + max +
    " consultas físicas de mañana (quedarían " + despues[d] + ")").join("; ") +
    ". No se puede marcar como reajustado. Avisa al coordinador.";
}
