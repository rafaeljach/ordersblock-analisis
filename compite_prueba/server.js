'use strict';
// Compite y gana · servidor de PRUEBA (dinero ficticio). Node 22+, sin dependencias.
// No usa Cloudflare Workers ni toca ordersblock.com: corre aparte en su propio puerto.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const R = require('./reglas');
const { crearPrecios, ACTIVOS } = require('./precios');
const { crearBots } = require('./bots');
const { crearLector } = require('./analizador');

const VERSION = 'prueba-5';
const PORT = Number(process.env.PORT || 8095);
const HOST = process.env.HOST || '127.0.0.1';
const ADMIN_KEY = process.env.ADMIN_KEY || '';            // la escribe Rafael en el droplet; nunca en el código
const DATA = process.env.DATA || path.join(__dirname, 'datos_prueba.json');
const SALDO_PRUEBA = Number(process.env.SALDO_PRUEBA || 50);
const ESPERA_TERCERO_MS = Number(process.env.ESPERA_TERCERO_MS || 15e3);
const MAX_USUARIOS = Number(process.env.MAX_USUARIOS || 1000);
const PAISES = ['CO', 'VE', 'EC', 'PE', 'MX', 'AR', 'CL', 'PA', 'US', 'ES', 'OTRO'];

function crearServidor({ modoPrecios = process.env.FEED || 'real', ahora = () => Date.now(), log = console.log, archivo = DATA, adminKey = ADMIN_KEY, frescoMs = 5e3,
  nBots = Number(process.env.BOTS ?? 6), analizadorUrl = process.env.ANALIZADOR_URL || 'http://127.0.0.1:8091', apiKeyAnalizador = process.env.ORDERSBLOCK_API_KEY || '',
  fetchFn = (typeof fetch === 'function' ? fetch : null), maxPartidasBots = Number(process.env.MAX_PARTIDAS_BOTS || 3) } = {}) {
  const precios = crearPrecios({ modo: modoPrecios, log, ahora });
  const cfg = { ...R.CFG };
  let S = { usuarios: {}, partidas: {}, historial: [], libro: [], cola: [], advertencias: [], cfg: { duracionMin: 30 } };
  try { S = { ...S, ...JSON.parse(fs.readFileSync(archivo, 'utf8')) }; } catch (e) {}
  S.cfg = { salaAbierta: true, botsActivos: true, botsContraPersonas: true, partidasBots: maxPartidasBots, ...S.cfg };
  aplicarDuracion(S.cfg.duracionMin);
  const tokens = {};                // hash -> id
  for (const u of Object.values(S.usuarios)) tokens[u.th] = u.id;
  const sse = {};                   // id -> Set(res)
  const tickets = {};               // boleto de un solo uso para abrir eventos (el token no viaja en la URL)
  const limIP = {};                 // ip -> {clave: {desde, n}}
  // Límite de precio fresco: BTC 5 s; oro 15 s (Kraken lo mueve con cada cambio de la punta, pero hay ratos quietos).
  const limite = a => a === 'ORO' ? frescoMs * 3 : frescoMs;
  const fresco = (a, t) => !!precios.ultimo[a] && t - (precios.vivo[a] || 0) <= limite(a);
  function cuota(ip, clave, max, ventanaMs) {
    const x = (limIP[ip] = limIP[ip] || {}), t = ahora();
    if (!x[clave] || t - x[clave].desde > ventanaMs) x[clave] = { desde: t, n: 0 };
    return ++x[clave].n <= max;
  }
  // Solo se cree la cabecera de IP si la conexión viene del propio droplet (túnel de Cloudflare o nginx local).
  // Con el túnel, Cloudflare reescribe cf-connecting-ip y el cliente no puede falsificarla.
  const CABECERA_IP = (process.env.CABECERA_IP || 'cf-connecting-ip').toLowerCase();
  function ipDe(req) {
    const remoto = String(req.socket.remoteAddress || '');
    const local = remoto === '127.0.0.1' || remoto === '::1' || remoto === '::ffff:127.0.0.1';
    const h = local ? String(req.headers[CABECERA_IP] || '').split(',').pop().trim() : '';
    return h || remoto;
  }
  let sucio = true;

  // Partidas que quedaron a medias por un reinicio: se anulan y se devuelve la inscripción.
  for (const p of Object.values(S.partidas)) if (p.estado === 'en_curso') anular(p, 'reinicio del servidor');
  S.cola = [];

  function aplicarDuracion(min) {
    cfg.DURACION_MS = min * 60e3;
    cfg.GAP_MS = Math.round(min * 60e3 / 6);      // 30 min -> 5 min entre aperturas
    cfg.DESCONEXION_MS = Math.round(min * 60e3 / 6); // 30 min -> 5 min sin conexión
    S.cfg.duracionMin = min;
  }
  const hoy = () => new Date(ahora()).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  const sha = s => crypto.createHash('sha256').update(s).digest('hex');
  function dia(u) { if (!u.dia || u.dia.fecha !== hoy()) u.dia = { fecha: hoy(), partidas: 0, perdidas: 0, advertida: false, pendiente: false }; return u.dia; }
  function activasDe(id) { return Object.values(S.partidas).filter(p => p.estado === 'en_curso' && p.jugadores.some(j => j.id === id)); }
  function reservado(id) { return S.cola.filter(c => c.id === id).length * cfg.INSCRIPCION; }
  function disponible(u) { return R.r2(u.saldo - reservado(u.id)); }

  function registrar(alias, pais, mayor) {
    if (!/^[A-Za-z0-9_]{3,16}$/.test(alias || '')) return { error: 'El alias va de 3 a 16 letras, números o _' };
    if (/^bot_/i.test(alias)) return { error: 'Los alias que empiezan con bot_ son de los bots de práctica' };
    if (!PAISES.includes(pais)) return { error: 'Elige tu país de residencia' };
    if (mayor !== true) return { error: 'Debes declarar que eres mayor de 18 años' };
    if (Object.values(S.usuarios).some(u => u.alias.toLowerCase() === alias.toLowerCase())) return { error: 'Ese alias ya existe' };
    if (Object.keys(S.usuarios).length >= MAX_USUARIOS) return { error: 'La prueba está llena' };
    const id = 'u' + crypto.randomBytes(5).toString('hex');
    const token = crypto.randomBytes(24).toString('hex');
    const u = { id, alias, pais, paisEstado: 'declarado', mayor18En: ahora(), th: sha(token), saldo: 0, creado: ahora(),
      stats: { jugadas: 0, ganadas: 0, neto: 0, mejor: null } };
    S.usuarios[id] = u; tokens[u.th] = id;
    recargar(u, SALDO_PRUEBA, 'Saldo inicial de prueba');
    sucio = true;
    return { token, id };
  }
  function recargar(u, m, concepto) {
    R.asiento(S.libro, ahora(), concepto, [{ cuenta: 'activo:billetera_prueba', debe: m }, { cuenta: 'pasivo:custodia:' + u.id, haber: m }], { usuario: u.id });
    u.saldo = R.r2(u.saldo + m); sucio = true;
  }

  // ---- Bots: cuentas marcadas, país BOT (sus cifras van aparte de las nacionales e internacionales) ----
  function registrarBot(alias) {
    const ex = Object.values(S.usuarios).find(u => u.alias === alias && u.bot);
    if (ex) return ex.id;
    const id = 'b' + crypto.randomBytes(5).toString('hex');
    const u = { id, alias, pais: 'BOT', bot: true, th: sha(crypto.randomBytes(24).toString('hex')), saldo: 0, creado: ahora(), stats: { jugadas: 0, ganadas: 0, neto: 0, mejor: null } };
    S.usuarios[id] = u; tokens[u.th] = id; recargar(u, 100, 'Saldo de bots (entrenamiento)');
    return id;
  }
  const lector = crearLector({ S, url: analizadorUrl, apiKey: apiKeyAnalizador, fetchFn, log });
  const bots = nBots > 0 ? crearBots({ S, cfg, ahora, log, registrarBot, recargar, lector, cantidad: nBots }) : null;
  const esBot = id => !!(S.usuarios[id] && S.usuarios[id].bot);

  function buscar(u) {
    if (!S.cfg.salaAbierta) return { error: 'La sala está cerrada por mantenimiento; vuelve en un rato' };
    if (u.suspendido) return { error: 'Tu cuenta de prueba está suspendida' };
    const d = dia(u);
    if (d.pendiente) return { error: 'Responde la advertencia antes de seguir', advertencia: true };
    if (d.partidas + S.cola.filter(c => c.id === u.id).length >= cfg.MAX_PARTIDAS_DIA) return { error: 'Llegaste a 100 partidas hoy' };
    if (activasDe(u.id).length + S.cola.filter(c => c.id === u.id).length >= cfg.MAX_SIMULTANEAS) return { error: 'Máximo 2 partidas a la vez' };
    if (disponible(u) < cfg.INSCRIPCION) return { error: 'Saldo de prueba insuficiente' };
    S.cola.push({ id: u.id, t: ahora() }); sucio = true;
    return { ok: true, enCola: S.cola.filter(c => c.id === u.id).length };
  }
  function cancelar(u) {
    const i = S.cola.findIndex(c => c.id === u.id);
    if (i < 0) return { error: 'No estás esperando partida' };
    S.cola.splice(i, 1); sucio = true; return { ok: true };
  }

  function opcionesActivo(t) { return ACTIVOS.filter(a => fresco(a, t) && (a !== 'ORO' || (R.oroAbierto(t) && R.oroAbierto(t + cfg.DURACION_MS)))); }
  function crearPartida(ids, t, activo) {
    const pid = 'p' + crypto.randomBytes(4).toString('hex');
    const p = R.nuevaPartida(pid, activo, ids.map(id => ({ id, alias: S.usuarios[id].alias })), t, cfg);
    const lineas = [];
    for (const j of p.jugadores) {
      const u = S.usuarios[j.id];
      if (u.bot && bots) bots.mantenerSaldo(u);
      lineas.push({ cuenta: 'pasivo:custodia:' + j.id, debe: cfg.INSCRIPCION });
      u.saldo = R.r2(u.saldo - cfg.INSCRIPCION); if (!u.bot) dia(u).partidas++;
      if (!u.bot && !(sse[j.id] && sse[j.id].size)) j.desconectadoDesde = t;
    }
    lineas.push({ cuenta: 'pasivo:en_juego:' + pid, haber: R.r2(ids.length * cfg.INSCRIPCION) });
    R.asiento(S.libro, t, 'Inscripciones partida ' + pid, lineas, { partida: pid });
    S.partidas[pid] = p; sucio = true;
    log('Partida ' + pid + ' ' + activo + ' con ' + p.jugadores.map(j => j.alias).join(', '));
    return p;
  }
  function emparejar() {
    const t = ahora();
    const opciones = opcionesActivo(t);
    if (!opciones.length) return;   // sin precio fresco no arranca nada
    // 1) Personas: 3 si hay 3 esperando; 2 si llevan 15 s; una sola que lleva 15 s juega con un bot.
    if (S.cola.length) {
      const distintos = [];
      for (const c of S.cola) if (!distintos.some(x => x.id === c.id)) distintos.push(c);
      let ids = null;
      if (distintos.length >= 3) ids = distintos.slice(0, 3).map(c => c.id);
      else if (distintos.length === 2 && t - distintos[0].t >= ESPERA_TERCERO_MS) ids = distintos.map(c => c.id);
      else if (distintos.length === 1 && t - distintos[0].t >= ESPERA_TERCERO_MS && bots && S.cfg.botsActivos && S.cfg.botsContraPersonas) {
        const libre = bots.libres(activasDe, cfg.MAX_SIMULTANEAS);
        if (libre.length) ids = [distintos[0].id, libre[crypto.randomInt(libre.length)].id];
      }
      if (ids) {
        for (const id of ids) { const i = S.cola.findIndex(c => c.id === id); if (i >= 0) S.cola.splice(i, 1); }
        crearPartida(ids, t, opciones[crypto.randomInt(opciones.length)]);
      }
    }
    // 2) Bots entre ellos: hasta maxPartidasBots a la vez, con bots que no estén jugando.
    if (bots && S.cfg.botsActivos) {
      const entreBots = Object.values(S.partidas).filter(p => p.estado === 'en_curso' && p.jugadores.every(j => esBot(j.id))).length;
      if (entreBots < S.cfg.partidasBots) {
        const libres = bots.libres(activasDe, 1).sort(() => Math.random() - 0.5);
        const n = libres.length >= 3 && Math.random() < 0.4 ? 3 : 2;
        if (libres.length >= n) crearPartida(libres.slice(0, n).map(b => b.id), t, opciones[crypto.randomInt(opciones.length)]);
      }
    }
  }

  function anular(p, motivo) {
    const lineas = [{ cuenta: 'pasivo:en_juego:' + p.id, debe: R.r2(p.jugadores.length * cfg.INSCRIPCION) }];
    for (const j of p.jugadores) { lineas.push({ cuenta: 'pasivo:custodia:' + j.id, haber: cfg.INSCRIPCION }); const u = S.usuarios[j.id]; if (u) u.saldo = R.r2(u.saldo + cfg.INSCRIPCION); }
    R.asiento(S.libro, ahora(), 'Anulada ' + p.id + ' (' + motivo + ')', lineas, { partida: p.id });
    p.estado = 'anulada'; p.motivo = motivo; sucio = true;
  }

  function cerrarPartida(p, precio, t) {
    const res = R.terminar(p, precio, t);
    R.asientosResultado(S.libro, t, p, res, id => S.usuarios[id].pais);
    for (const j of p.jugadores) {
      const u = S.usuarios[j.id], pago = res.pagos[j.id] || 0;
      u.saldo = R.r2(u.saldo + pago);
      u.stats.jugadas++; u.stats.neto = R.r2(u.stats.neto + pago - cfg.INSCRIPCION);
      if (res.ganador === j.id) u.stats.ganadas++;
      const g = R.r2((j.saldo - cfg.SALDO_FICTICIO) / cfg.SALDO_FICTICIO * 100);
      if (j.ops.length && (u.stats.mejor === null || g > u.stats.mejor)) u.stats.mejor = g;
      if (pago < cfg.INSCRIPCION && !u.bot) {
        const d = dia(u); d.perdidas++;
        if (d.perdidas >= 3 && !d.advertida) { d.advertida = true; d.pendiente = true; }
      }
    }
    if (bots) bots.aprender(p, res);   // también registra lo que hicieron las personas (sin usarlo contra ellas)
    sucio = true;
    log('Fin ' + p.id + ' · ' + res.caso + ' · ganador ' + (res.ganador ? S.usuarios[res.ganador].alias : 'nadie'));
  }

  let ultimoAlgo = 0, ultimoArchivo = 0;
  function ciclo() {
    const t = ahora();
    emparejar();
    for (const p of Object.values(S.partidas)) {
      if (p.estado !== 'en_curso') continue;
      const u = precios.ultimo[p.activo];
      const ok = fresco(p.activo, t);
      if (t >= p.tFin) {
        if (ok) cerrarPartida(p, u.p, t);
        else if (t - p.tFin > limite(p.activo)) anular(p, 'sin precio confiable al cierre');
        continue;
      }
      if (!ok) continue;               // con precio viejo no se cierra ni se abre nada
      if (R.vigilar(p, u.p, t).length) sucio = true;
      if (t - ultimoAlgo >= 5e3) {
        if (R.turnoAlgoritmo(p, u.p, t, precios.velas[p.activo]).length) sucio = true;
        if (bots && p.jugadores.some(j => esBot(j.id))) { bots.turno(p, t, u.p, precios.velas[p.activo]); sucio = true; }
      }
    }
    if (t - ultimoAlgo >= 5e3) lector.medirAciertos(t, a => fresco(a, t) ? precios.ultimo[a].p : null);
    if (t - ultimoAlgo >= 5e3) ultimoAlgo = t;
    if (t - ultimoArchivo >= 60e3) { ultimoArchivo = t; archivar(t); }
  }
  // Las partidas cerradas hace más de 10 minutos salen de la memoria activa a un historial compacto.
  function archivar(t) {
    for (const [id, p] of Object.entries(S.partidas)) {
      if (p.estado === 'en_curso' || t - p.tFin < 10 * 60e3) continue;
      S.historial.push({ id, activo: p.activo, t0: p.t0, estado: p.estado, caso: p.resultado ? p.resultado.caso : p.motivo,
        jugadores: p.jugadores.map(j => j.id), pagos: p.resultado ? p.resultado.pagos : null });
      delete S.partidas[id]; sucio = true;
    }
    if (S.historial.length > 20000) S.historial.splice(0, S.historial.length - 20000);
  }

  function orden(u, b) {
    if (u.suspendido && b.accion !== 'cerrar') return { error: 'Tu cuenta de prueba está suspendida' };   // sí puede cerrar lo abierto
    const p = S.partidas[b.partida];
    if (!p || !p.jugadores.some(j => j.id === u.id)) return { error: 'Partida no encontrada' };
    const pr = precios.ultimo[p.activo];
    if (!fresco(p.activo, ahora())) return { error: 'Sin precio en este momento, intenta de nuevo' };
    const r = b.accion === 'cerrar' ? R.cerrar(p, u.id, pr.p, ahora(), 'manual', b.posicion)
      : R.abrir(p, u.id, Number(b.dir), Number(b.pct), pr.p, ahora(), false);
    if (r.ok) sucio = true;
    return r.ok ? { ok: true, precio: pr.p } : { error: r.error };
  }

  // Nuestro algoritmo para el jugador: la misma lectura que usan los bots en este bloque de 30 min.
  function analisisPara(u, pid) {
    const p = S.partidas[pid];
    if (!p || !p.jugadores.some(j => j.id === u.id)) return { error: 'Partida no encontrada' };
    if (p.estado !== 'en_curso') return { error: 'La partida terminó' };
    const pr = precios.ultimo[p.activo];
    if (!pr) return { error: 'Sin precio en este momento' };
    const l = lector.lectura(p.activo, ahora(), pr.p, precios.velas[p.activo]);
    return { ok: true, activo: p.activo, fuente: l.fuente, detalle: l.detalle, pendiente: !!l.pendiente, sinAnalizador: !!l.sinAnalizador, proximaMs: l.proximaMs, desde: l.t || null };
  }
  function responderAdvertencia(u, acepta) {
    const d = dia(u);
    if (!d.pendiente) return { error: 'No hay advertencia pendiente' };
    d.pendiente = false;
    S.advertencias.push({ usuario: u.id, t: ahora(), respuesta: acepta ? 'acepto_seguir' : 'salio' });
    sucio = true; return { ok: true };
  }

  // ---- vistas que se envían ----
  function vistaPartida(p, yo, t) {
    const pr = precios.ultimo[p.activo];
    const precio = pr ? pr.p : null;
    return { id: p.id, activo: p.activo, estado: p.estado, motivo: p.motivo || null, t0: p.t0, tFin: p.tFin, gapMs: p.gapMs, resultado: p.resultado,
      jugadores: p.jugadores.map(j => {
        const v = { alias: j.alias, yo: j.id === yo, bot: esBot(j.id), crecimiento: precio ? R.r2(R.crecimiento(j, precio) * 100) : 0,
          ops: j.ops.length + j.posiciones.length, perdio: j.perdio, algoritmo: j.desconectadoDesde !== null && t - j.desconectadoDesde >= p.desconexionMs };
        if (j.id === yo) Object.assign(v, { saldo: j.saldo, libre: R.saldoLibre(j, precio), equity: precio ? R.r2(R.equity(j, precio)) : j.saldo,
          posiciones: j.posiciones.map(s => ({ id: s.id, dir: s.dir, pct: s.pct, margen: s.margen, entrada: s.entrada, algo: s.algo, pnl: precio ? R.r2(R.pnl(s, precio)) : 0 })),
          historial: j.ops.slice(-20), cerradas: j.ops.length, bloqueo: R.bloqueoApertura(p, j, t, precio), pago: p.resultado ? p.resultado.pagos[j.id] : null });
        return v;
      }) };
  }
  function vistaUsuario(u) {
    const t = ahora(), d = dia(u);
    const recientes = Object.values(S.partidas).filter(p => p.jugadores.some(j => j.id === u.id) && (p.estado === 'en_curso' || t - p.tFin < 120e3))
      .sort((a, b) => b.t0 - a.t0).slice(0, 4).map(p => vistaPartida(p, u.id, t));
    return { tipo: 'estado', t, usuario: { alias: u.alias, pais: u.pais, saldo: u.saldo, disponible: disponible(u), stats: u.stats,
      enCola: S.cola.filter(c => c.id === u.id).length, hoy: { partidas: d.partidas, advertencia: d.pendiente } },
      partidas: recientes, cola: new Set(S.cola.map(c => c.id)).size, duracionMin: S.cfg.duracionMin, salaAbierta: S.cfg.salaAbierta,
      esperaBotS: bots && S.cfg.botsActivos && S.cfg.botsContraPersonas ? Math.round(ESPERA_TERCERO_MS / 1000) : null };
  }
  function ranking() {
    return Object.values(S.usuarios).filter(u => u.stats.jugadas > 0)
      .map(u => ({ alias: u.alias, bot: !!u.bot, jugadas: u.stats.jugadas, ganadas: u.stats.ganadas, neto: u.stats.neto, mejor: u.stats.mejor }))
      .sort((a, b) => b.ganadas - a.ganadas || b.neto - a.neto).slice(0, 50);
  }
  // Lo que ganaron o perdieron los bots en total: saldo actual menos todo lo que se les recargó.
  function netoBots(saldos) {
    let recargado = 0, saldo = 0;
    for (const u of Object.values(S.usuarios)) if (u.bot) saldo += -(saldos['pasivo:custodia:' + u.id] || 0);
    // Las inscripciones de bots en partidas en curso todavía son suyas (están en juego, no perdidas).
    for (const p of Object.values(S.partidas)) if (p.estado === 'en_curso') for (const j of p.jugadores) if (S.usuarios[j.id] && S.usuarios[j.id].bot) saldo += cfg.INSCRIPCION;
    for (const a of S.libro) if (/^(Saldo|Recarga) de bots/.test(a.concepto)) recargado += a.lineas[0].debe || 0;
    return R.r2(saldo - recargado);
  }
  function resumenAdmin() {
    const saldos = R.saldosCuentas(S.libro);
    const activo = saldos['activo:billetera_prueba'] || 0;
    const pasivos = Object.entries(saldos).filter(([k]) => k.startsWith('pasivo:')).reduce((a, [, v]) => a - v, 0);
    const ingresos = Object.entries(saldos).filter(([k]) => k.startsWith('ingreso:')).reduce((a, [, v]) => a - v, 0);
    const descuadres = Object.values(S.usuarios).filter(u => Math.abs(-(saldos['pasivo:custodia:' + u.id] || 0) - u.saldo) > 0.001).map(u => u.alias);
    const porEstado = {};
    for (const p of Object.values(S.partidas)) porEstado[p.estado] = (porEstado[p.estado] || 0) + 1;
    return { version: VERSION, usuarios: Object.keys(S.usuarios).length, partidas: porEstado, cola: S.cola.length,
      cuadre: { activo: R.r2(activo), pasivos: R.r2(pasivos), ingresos: R.r2(ingresos), cuadra: Math.abs(activo - pasivos - ingresos) < 0.001, descuadres },
      ingresos: R.reporteIngresos(S.libro), advertencias: S.advertencias.slice(-50).map(a => ({ t: a.t, respuesta: a.respuesta, alias: (S.usuarios[a.usuario] || {}).alias || '' })), precios: precios.estado(), duracionMin: S.cfg.duracionMin,
      asientos: S.libro.slice(-30), bots: bots ? { ...bots.resumen(), resultadoNetoUSD: netoBots(saldos) } : null,
      analizador: lector.resumen(), config: { ...S.cfg }, usuariosLista: listaUsuarios(saldos), partidasLista: listaPartidas() };
  }
  function listaUsuarios(saldos) {
    return Object.values(S.usuarios).filter(u => !u.bot).map(u => ({ alias: u.alias, pais: u.pais, saldo: u.saldo, jugadas: u.stats.jugadas, ganadas: u.stats.ganadas,
      neto: u.stats.neto, suspendido: !!u.suspendido, enLinea: !!(sse[u.id] && sse[u.id].size), creado: u.creado })).sort((a, b) => b.creado - a.creado);
  }
  function listaPartidas() {
    const t = ahora();
    const vivas = Object.values(S.partidas).filter(p => p.estado === 'en_curso').map(p => {
      const pr = precios.ultimo[p.activo];
      return { id: p.id, activo: p.activo, estado: p.estado, t0: p.t0, tFin: p.tFin, restanteS: Math.max(0, Math.round((p.tFin - t) / 1000)),
        jugadores: p.jugadores.map(j => ({ alias: j.alias, bot: esBot(j.id), ops: j.ops.length + j.posiciones.length, crecimiento: pr ? R.r2(R.crecimiento(j, pr.p) * 100) : 0 })) };
    });
    const nombre = id => (S.usuarios[id] || {}).alias || id;
    const recientes = [...Object.values(S.partidas).filter(p => p.estado !== 'en_curso').map(p => ({ id: p.id, activo: p.activo, estado: p.estado, t0: p.t0,
      caso: p.resultado ? p.resultado.caso : p.motivo, ganador: p.resultado && p.resultado.ganador ? nombre(p.resultado.ganador) : null, jugadores: p.jugadores.map(j => j.alias) })),
      ...S.historial.slice(-40).map(h => ({ id: h.id, activo: h.activo, estado: h.estado, t0: h.t0, caso: h.caso, ganador: h.pagos ? nombre(Object.keys(h.pagos).find(k => h.pagos[k] > 2.5) || '') : null, jugadores: h.jugadores.map(nombre) }))]
      .sort((a, b) => b.t0 - a.t0).slice(0, 40);
    return { vivas, recientes };
  }

  // ---- HTTP ----
  const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
  const enviar = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const limPet = {};
  function porToken(req) { const t = req.headers['x-token'] || ''; return t ? S.usuarios[tokens[sha(t)]] : null; }

  function leerCuerpo(req) {
    return new Promise((ok, mal) => {
      let s = ''; req.on('data', c => { s += c; if (s.length > 10e3) { mal(new Error('grande')); req.destroy(); } });
      req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { mal(e); } });
    });
  }

  const servidor = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const r = url.pathname;
    try {
      if (req.method === 'GET' && (r === '/' || r === '/index.html')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(html); }
      if (r === '/api/salud') return enviar(res, 200, { ok: true, version: VERSION, precios: precios.estado() });
      if (r === '/api/ranking') return enviar(res, 200, ranking());
      if (r === '/api/velas') { const a = url.searchParams.get('activo'); return enviar(res, ACTIVOS.includes(a) ? 200 : 400, ACTIVOS.includes(a) ? precios.velas[a].slice(-300) : { error: 'activo' }); }
      if (r === '/api/eventos') {
        const b = url.searchParams.get('boleto') || '', bt = tickets[b];
        delete tickets[b];
        const u = bt && bt.exp > ahora() ? S.usuarios[bt.id] : null;
        if (!u) return enviar(res, 401, { error: 'Sesión no válida' });
        if (sse[u.id] && sse[u.id].size >= 3) return enviar(res, 429, { error: 'Máximo 3 pestañas abiertas' });
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write('retry: 2000\n\n');
        (sse[u.id] = sse[u.id] || new Set()).add(res);
        for (const p of activasDe(u.id)) { const j = p.jugadores.find(x => x.id === u.id); j.desconectadoDesde = null; }
        req.on('close', () => {
          sse[u.id].delete(res);
          if (!sse[u.id].size) for (const p of activasDe(u.id)) { const j = p.jugadores.find(x => x.id === u.id); if (j.desconectadoDesde === null) j.desconectadoDesde = ahora(); }
        });
        res.write('data: ' + JSON.stringify(vistaUsuario(u)) + '\n\n');
        return;
      }
      if (r.startsWith('/api/admin/')) {
        const dada = Buffer.from(String(req.headers['x-admin-key'] || '')), real = Buffer.from(adminKey);
        const valida = adminKey && dada.length === real.length && crypto.timingSafeEqual(dada, real);
        if (!valida) { if (!cuota(ipDe(req), 'admin', 5, 60e3)) return enviar(res, 429, { error: 'Demasiados intentos' }); return enviar(res, 403, { error: 'Clave de administrador' }); }
        if (r === '/api/admin/resumen') return enviar(res, 200, resumenAdmin());
        if (r === '/api/admin/libro') return enviar(res, 200, { libro: S.libro, usuarios: Object.fromEntries(Object.values(S.usuarios).map(u => [u.id, { alias: u.alias, pais: u.pais, bot: !!u.bot }])) });
        if (req.method !== 'POST') return enviar(res, 404, { error: 'ruta' });
        const b = await leerCuerpo(req);
        if (r === '/api/admin/duracion') { const m = Number(b.minutos); if (![5, 10, 15, 30].includes(m)) return enviar(res, 400, { error: '5, 10, 15 o 30' }); aplicarDuracion(m); sucio = true; return enviar(res, 200, { ok: true, duracionMin: m }); }
        if (r === '/api/admin/config') {
          if (b.duracionMin !== undefined && ![5, 10, 15, 30].includes(Number(b.duracionMin))) return enviar(res, 400, { error: 'Duración: 5, 10, 15 o 30' });
          if (b.partidasBots !== undefined && !(Number.isInteger(Number(b.partidasBots)) && Number(b.partidasBots) >= 0 && Number(b.partidasBots) <= 3)) return enviar(res, 400, { error: 'Partidas de bots: 0 a 3' });
          for (const k of ['salaAbierta', 'botsActivos', 'botsContraPersonas']) if (b[k] !== undefined && typeof b[k] !== 'boolean') return enviar(res, 400, { error: k + ' debe ser sí o no' });
          // Todo validado: ahora se aplica
          if (b.duracionMin !== undefined) aplicarDuracion(Number(b.duracionMin));
          if (b.partidasBots !== undefined) S.cfg.partidasBots = Number(b.partidasBots);
          for (const k of ['salaAbierta', 'botsActivos', 'botsContraPersonas']) if (b[k] !== undefined) S.cfg[k] = b[k];
          if (S.cfg.salaAbierta === false) S.cola = [];          // al cerrar la sala se vacía la espera (no se cobró nada)
          sucio = true; log('Panel: configuración ' + JSON.stringify(S.cfg)); return enviar(res, 200, { ok: true, config: S.cfg });
        }
        if (r === '/api/admin/anular') {
          const p = S.partidas[b.partida];
          if (!p || p.estado !== 'en_curso') return enviar(res, 400, { error: 'Esa partida no está en curso' });
          anular(p, 'anulada desde el panel'); return enviar(res, 200, { ok: true });
        }
        if (r === '/api/admin/suspender') {
          const u = Object.values(S.usuarios).find(x => x.alias === b.alias && !x.bot);
          if (!u) return enviar(res, 400, { error: 'Alias no encontrado' });
          u.suspendido = b.suspendido === true; if (u.suspendido) S.cola = S.cola.filter(c => c.id !== u.id);
          sucio = true; return enviar(res, 200, { ok: true, suspendido: u.suspendido });
        }
        if (r === '/api/admin/recargar') { const u = Object.values(S.usuarios).find(x => x.alias === b.alias && !x.bot); const m = Number(b.monto); if (!u || !(m > 0 && m <= 100)) return enviar(res, 400, { error: 'alias o monto' }); recargar(u, m, 'Recarga de prueba (admin)'); return enviar(res, 200, { ok: true, saldo: u.saldo }); }
        return enviar(res, 404, { error: 'ruta' });
      }
      if (req.method !== 'POST') return enviar(res, 404, { error: 'ruta' });
      const b = await leerCuerpo(req);
      if (r === '/api/registro') {
        // 30 cuentas por hora por conexión: alcanza para un salón de clase en el mismo wifi
        const ip = ipDe(req), q = (limIP[ip] = limIP[ip] || {}).registro;
        if (q && ahora() - q.desde <= 3600e3 && q.n >= 30) return enviar(res, 429, { error: 'Demasiados registros desde esta conexión; intenta más tarde' });
        const x = registrar(b.alias, b.pais, b.mayor18);
        if (!x.error) cuota(ip, 'registro', 30, 3600e3);
        return enviar(res, x.error ? 400 : 200, x);
      }
      const u = porToken(req);
      if (!u) return enviar(res, 401, { error: 'Sesión no válida' });
      const seg = Math.floor(ahora() / 1000); limPet[u.id] = limPet[u.id] && limPet[u.id].s === seg ? { s: seg, n: limPet[u.id].n + 1 } : { s: seg, n: 1 };
      if (limPet[u.id].n > 10) return enviar(res, 429, { error: 'Demasiadas peticiones' });
      let x;
      if (r === '/api/boleto' && sse[u.id] && sse[u.id].size >= 3) return enviar(res, 429, { error: 'Máximo 3 pestañas abiertas', pestanas: true });
      if (r === '/api/boleto') { const k = crypto.randomBytes(18).toString('hex'); tickets[k] = { id: u.id, exp: ahora() + 60e3 }; for (const [kk, v] of Object.entries(tickets)) if (v.exp < ahora()) delete tickets[kk]; x = { boleto: k }; }
      else if (r === '/api/analisis') x = analisisPara(u, b.partida);
      else if (r === '/api/buscar') x = buscar(u);
      else if (r === '/api/cancelar') x = cancelar(u);
      else if (r === '/api/orden') x = orden(u, b);
      else if (r === '/api/advertencia') x = responderAdvertencia(u, b.acepta === true);
      else return enviar(res, 404, { error: 'ruta' });
      return enviar(res, x.error ? 400 : 200, x);
    } catch (e) { log('Error ' + r + ': ' + e.message); return enviar(res, 400, { error: 'Petición inválida' }); }
  });

  // Empuje a cada jugador: precio cada 0.5 s (respaldo del gráfico) y su estado cada 1 s.
  let paso = 0;
  function empujar() {
    paso++;
    const tick = 'data: ' + JSON.stringify({ tipo: 'precio', precios: Object.fromEntries(ACTIVOS.map(a => [a, precios.ultimo[a] || null])) }) + '\n\n';
    for (const [id, set] of Object.entries(sse)) {
      if (!set.size) continue;
      const est = paso % 2 === 0 ? 'data: ' + JSON.stringify(vistaUsuario(S.usuarios[id])) + '\n\n' : null;
      for (const res of set) { res.write(tick); if (est) res.write(est); }
    }
  }
  function guardar() {
    if (!sucio) return; sucio = false;
    const tmp = archivo + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(S)); fs.renameSync(tmp, archivo);
  }
  const timers = [];
  function iniciar(port = PORT, host = HOST) {
    precios.iniciar();
    timers.push(setInterval(ciclo, 250), setInterval(empujar, 500), setInterval(guardar, 3000));
    return new Promise(ok => servidor.listen(port, host, () => { log('Compite y gana (prueba) en http://' + host + ':' + servidor.address().port); ok(servidor.address().port); }));
  }
  function parar() { timers.forEach(clearInterval); precios.parar(); guardar(); for (const s of Object.values(sse)) for (const r of s) r.end(); servidor.close(); }

  return { iniciar, parar, S, precios, ciclo, archivar, registrar, buscar, orden, resumenAdmin, vistaUsuario, cfg, aplicarDuracion };
}

if (require.main === module) {
  if (!ADMIN_KEY) console.log('Aviso: sin ADMIN_KEY el panel de administración queda cerrado.');
  const s = crearServidor();
  s.iniciar();
  process.on('SIGTERM', () => { s.parar(); process.exit(0); });
  process.on('SIGINT', () => { s.parar(); process.exit(0); });
}

module.exports = { crearServidor };
