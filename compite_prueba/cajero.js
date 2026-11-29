'use strict';
// Compite y gana · cajero en Polygon: depósitos verificados en la cadena y retiros que paga Rafael desde el panel.
// Es una billetera APARTE de la de ordersblock.com: nada de lo de aquí toca los créditos ni las recargas de OrdersBlock.
//
// Depósito sin que nadie pueda reclamar la transacción de otro: el jugador primero pide un depósito por un monto; el servidor le
// asigna ese monto con unos centavos propios (p. ej. 10.37) que ningún otro depósito abierto tiene, y solo esa persona puede
// acreditar una transferencia de EXACTAMENTE ese monto. La dirección de destino es pública, así que sin esto cualquiera que mire
// la cadena podría pegar el hash de un depósito ajeno antes que su dueño.
const R = require('./reglas');

const TOKENS = {   // Polygon PoS, 6 decimales los tres
  '0xc2132d05d31c914a87c6611c10748aeb04b58e8f': 'USDT',
  '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 'USDC',
  '0x2791bca1f2de4661ed88a30c99a7a9449aa84174': 'USDC.e'
};
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const RPC_DEFECTO = ['https://polygon-bor-rpc.publicnode.com', 'https://polygon-rpc.com'];
const C = {
  DEP_MIN: 1, DEP_MAX: 2000, INTENCION_MS: 3 * 3600e3, CONFIRMACIONES: 30,
  RET_MIN: 0.5, RET_COMISION: 0.4, BLOQUEO_BILLETERA_MS: 48 * 3600e3
};
const esDir = d => /^0x[0-9a-f]{40}$/.test(String(d || '').toLowerCase());
const esHash = h => /^0x[0-9a-f]{64}$/.test(String(h || '').toLowerCase());
const micro = x => Math.round(Number(x) * 1e6);

/** Lector de la cadena: eth_getTransactionReceipt y eth_blockNumber con un segundo nodo de respaldo. */
function crearCadena({ fetchFn, rpc = RPC_DEFECTO, ms = 9000 }) {
  async function llamar(method, params) {
    let ultimo = 'sin nodos', vacio = false;
    for (const u of rpc) {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
      try {
        const r = await fetchFn(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: ctl.signal });
        if (!r.ok) { ultimo = 'HTTP ' + r.status; continue; }
        const d = await r.json();
        if (d && d.error) { ultimo = String(d.error.message || 'error').slice(0, 80); continue; }
        if (!d || d.result === null || d.result === undefined) { vacio = true; continue; }   // un nodo atrasado no sabe de la transacción: se pregunta al siguiente
        return { ok: true, result: d.result };
      } catch (e) { ultimo = e && e.name === 'AbortError' ? 'no respondió a tiempo' : String(e && e.message || e).slice(0, 80); } finally { clearTimeout(t); }
    }
    return vacio ? { ok: true, result: null } : { ok: false, error: ultimo };
  }
  /** Transferencias de stablecoins hacia `destinos` (una o varias direcciones) dentro de la transacción, con sus confirmaciones y la
   *  hora del bloque (para no aceptar un depósito pedido DESPUÉS de que la transferencia ya estaba en la cadena). */
  async function leer(txhash, destinos) {
    const q = await llamar('eth_getTransactionReceipt', [txhash]);
    if (!q.ok) return { ok: false, reintentar: true, error: 'Sin respuesta de la red Polygon (' + q.error + '). Intenta en un minuto.' };
    const rc = q.result;
    if (!rc || typeof rc !== 'object') return { ok: false, reintentar: true, error: 'La transacción todavía no aparece en Polygon. Espera un minuto y vuelve a intentar. Si la enviaste por otra red (Tron, BNB, Ethereum), no llegará aquí: escribe a soporte con el hash.' };
    if (rc.status !== '0x1') return { ok: false, error: 'Esa transacción falló en la red: no movió fondos' };
    const dest = new Set([].concat(destinos).map(d => String(d).toLowerCase())), pagos = [];
    for (const lg of rc.logs || []) {
      const tok = TOKENS[String(lg.address || '').toLowerCase()];
      if (!tok || !lg.topics || lg.topics.length < 3 || String(lg.topics[0]).toLowerCase() !== TRANSFER) continue;
      const a = '0x' + String(lg.topics[2]).slice(-40).toLowerCase();
      if (!dest.has(a)) continue;
      let v; try { v = BigInt(lg.data); } catch (e) { continue; }
      pagos.push({ token: tok, de: '0x' + String(lg.topics[1]).slice(-40).toLowerCase(), a, micro: Number(v) });
    }
    let conf = 0, horaBloque = null;
    try {
      const b = await llamar('eth_blockNumber', []);
      if (b.ok && b.result && rc.blockNumber) conf = Math.max(0, Number(BigInt(b.result) - BigInt(rc.blockNumber)) + 1);   // un nodo atrasado no da negativos
      const bl = rc.blockNumber ? await llamar('eth_getBlockByNumber', [rc.blockNumber, false]) : null;
      if (bl && bl.ok && bl.result && bl.result.timestamp) horaBloque = Number(BigInt(bl.result.timestamp)) * 1000;
    } catch (e) {}
    if (pagos.length && (!conf || !horaBloque)) return { ok: false, reintentar: true, error: 'La red Polygon no respondió del todo. Intenta en un minuto.' };
    return { ok: true, pagos, confirmaciones: conf, horaBloque };
  }
  return { leer, llamar };
}

/**
 * @param {{S:any, ahora:()=>number, cadena:{leer:Function}, guardarYa:()=>void, log?:Function}} o
 * S.cajero = { depositos: {txhash: {...}}, intenciones: [...], retiros: [...] }; la billetera de destino en S.cfg.billeteraDepositos.
 */
function crearCajero({ S, ahora, cadena, guardarYa, log = () => {} }) {
  S.cajero = S.cajero || {};
  const K = S.cajero; K.depositos = K.depositos || {}; K.intenciones = K.intenciones || []; K.retiros = K.retiros || []; K.revision = K.revision || [];
  for (const x of K.revision) if (!x.id) x.id = 'v' + (x.t || 0).toString(36) + Math.floor(Math.random() * 1e6).toString(36);   // revisiones de antes sin id
  const enCurso = new Set();
  const vigentes = t => K.intenciones.filter(i => i.estado === 'abierta' && i.vence > t);
  function limpiar(t) { for (const i of K.intenciones) if (i.estado === 'abierta' && i.vence <= t) i.estado = 'vencida'; if (K.intenciones.length > 5000) K.intenciones = K.intenciones.filter(i => i.estado === 'abierta' || t - i.t < 30 * 86400e3); }
  function destino() { const d = S.cfg && S.cfg.billeteraDepositos; return esDir(d) ? d.toLowerCase() : null; }
  // Direcciones a las que pudo llegar un depósito: la actual y las anteriores (si Rafael la cambió, lo enviado a la vieja no se pierde)
  function destinos() { return [...new Set([destino(), ...((S.cfg && S.cfg.billeterasAnteriores) || [])].filter(esDir))]; }
  // La intención tiene que existir AL MENOS 10 s antes de que el pago entrara al bloque (nadie puede pedirla mirando la cadena o el
  // mempool); el vencimiento sí tiene 2 minutos de holgura (el pago salió a tiempo y la red tardó en incluirlo).
  const ANTES_MS = 10e3, HOLGURA_MS = 120e3;

  function pedirDeposito(u, monto) {
    const t = ahora(); limpiar(t);
    if (!destino()) return { error: 'Los depósitos todavía no están habilitados' };
    const m = Math.floor(Number(monto));
    if (!(m >= C.DEP_MIN && m <= C.DEP_MAX)) return { error: 'El depósito va de ' + C.DEP_MIN + ' a ' + C.DEP_MAX + ' USD (en números enteros)' };
    const propia = vigentes(t).filter(i => i.usuario === u.id);
    if (propia.length >= 3) return { error: 'Ya tienes 3 depósitos esperando: usa uno de esos o espera a que venzan' };
    // los centavos tampoco se repiten con los que vencieron en las ultimas 24 h (esos todavia se pueden confirmar)
    const usados = new Set(K.intenciones.filter(i => (i.estado === 'abierta' && i.vence > t) || (i.estado === 'vencida' && t - i.vence < 24 * 3600e3)).map(i => micro(i.monto)));
    const libres = []; for (let c = 1; c <= 99; c++) if (!usados.has(micro(m + c / 100))) libres.push(c);
    if (!libres.length) return { error: 'Hay muchos depósitos de ese monto en curso; prueba con otro monto' };
    const c = libres[Math.floor(Math.random() * libres.length)];
    const i = { id: 'd' + t.toString(36) + Math.floor(Math.random() * 1e6).toString(36), usuario: u.id, monto: R.r2(m + c / 100), a: destino(), t, vence: t + C.INTENCION_MS, estado: 'abierta' };
    K.intenciones.push(i); guardarYa();
    return { ok: true, deposito: vistaIntencion(i), direccion: destino(), red: 'Polygon', tokens: ['USDT', 'USDC'] };
  }
  function vistaIntencion(i) { return { id: i.id, monto: i.monto, vence: i.vence, estado: i.estado }; }

  /** El jugador pega el hash. Acredita si la transacción mandó a la billetera de depósitos EXACTAMENTE el monto de una de SUS intenciones. */
  async function confirmarDeposito(u, txhash, acreditar) {
    const h = String(txhash || '').trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(h)) return { error: 'A ese hash le falta el 0x del inicio. Si el depósito fue por Polygon, pégalo con 0x adelante; si fue por Tron u otra red, no se acredita solo: escribe a soporte con el hash.' };
    if (!esHash(h)) return { error: 'El hash de la transacción empieza por 0x y tiene 66 caracteres' };
    const previo = K.depositos[h];
    if (previo && previo.estado === 'acreditado') return { error: previo.usuario === u.id ? 'Ese depósito ya se acreditó en tu cuenta' : 'Ese depósito ya fue acreditado a otra cuenta' };
    // solo frena SU propia revisión pendiente: que otro haya pegado el hash primero no le quita al dueño su acreditación
    if (K.revision.some(x => x.txhash === h && x.usuario === u.id && x.estado === 'pendiente')) return { error: 'Ese depósito ya está en revisión manual' };
    if (enCurso.has(h)) return { error: 'Ya se está verificando ese depósito' };
    const dest = destino(); if (!dest) return { error: 'Los depósitos todavía no están habilitados' };
    enCurso.add(h);
    try {
      const l = await cadena.leer(h, destinos());
      if (!l.ok) return { error: l.error, reintentar: !!l.reintentar };
      if (!l.pagos.length) return { error: 'Esa transacción no envió USDT ni USDC de Polygon a la dirección de depósitos de Compite y gana. Si enviaste otra moneda (por ejemplo POL), escribe a soporte con el hash.' };
      if (l.confirmaciones < C.CONFIRMACIONES) return { error: 'La transacción tiene ' + l.confirmaciones + ' de ' + C.CONFIRMACIONES + ' confirmaciones: vuelve a intentar en un minuto', reintentar: true };
      const t = ahora(); limpiar(t);
      const totalMicro = l.pagos.reduce((a, p) => a + p.micro, 0);
      const microA = a => l.pagos.filter(p => p.a === a).reduce((x, p) => x + p.micro, 0);
      // Una intención sirve para esta transferencia si: la pidió ANTES de que el pago entrara a la cadena, el pago entró antes de que
      // venciera, fue hacia la dirección que se le dio, y el monto es exactamente el suyo. Así nadie reclama un pago viejo ni ajeno.
      const sirve = x => (x.estado === 'abierta' || x.estado === 'vencida') && x.t <= l.horaBloque - ANTES_MS && l.horaBloque <= x.vence + HOLGURA_MS &&
        micro(x.monto) === microA(x.a || dest);
      const i = K.intenciones.find(x => x.usuario === u.id && sirve(x));
      if (!i) {
        // ¿Es el depósito de otra persona? Entonces no se le crea nada a quien pegó el hash: el dueño lo acredita cuando lo pegue.
        if (K.intenciones.some(x => x.usuario !== u.id && sirve(x))) return { error: 'Esa transacción no corresponde a ninguno de tus depósitos' };
        // el dinero llegó pero no coincide con ninguna intención: no se pierde, queda para revisión manual (con quién lo envió)
        if (!K.revision.some(x => x.txhash === h && x.usuario === u.id)) {
          K.revision.push({ id: 'v' + t.toString(36) + Math.floor(Math.random() * 1e6).toString(36), txhash: h, usuario: u.id, monto: R.r2(totalMicro / 1e6), micro: totalMicro,
            tokens: l.pagos.map(p => p.token), de: [...new Set(l.pagos.map(p => p.de))], a: [...new Set(l.pagos.map(p => p.a))], horaBloque: l.horaBloque, t, estado: 'pendiente' });
          guardarYa();
        }
        return { error: 'Recibimos ' + R.r2(totalMicro / 1e6) + ' USD en esa transacción, pero no coincide con ninguno de tus depósitos (monto exacto, pedido antes de enviar). Quedó en revisión manual: no se pierde.', revision: true };
      }
      const monto = R.r2(micro(i.monto) / 1e6);
      K.depositos[h] = { txhash: h, usuario: u.id, monto, tokens: l.pagos.map(p => p.token), de: l.pagos[0].de, intencion: i.id, t, estado: 'acreditado' };
      i.estado = 'usada'; i.txhash = h;
      for (const x of K.revision) if (x.txhash === h && x.estado === 'pendiente') { x.estado = 'acreditado_a_su_dueno'; x.resuelto = t; }
      acreditar(u, monto, 'Depósito Polygon ' + h.slice(0, 10) + '…', { txhash: h });
      guardarYa(); log('Depósito ' + monto + ' USD de ' + u.alias + ' ' + h);
      return { ok: true, monto, saldo: u.saldo };
    } finally { enCurso.delete(h); }
  }

  // ---- billetera de retiro y datos de identidad ----
  function ponerBilletera(u, dir) {
    const d = String(dir || '').trim().toLowerCase();
    if (!esDir(d)) return { error: 'Dirección de Polygon inválida: empieza por 0x y tiene 42 caracteres' };
    if (d === destino()) return { error: 'Esa es la dirección de depósitos de Compite y gana: pon la tuya' };
    if (u.billetera === d) return { ok: true, billetera: d };
    const cambio = !!u.billetera;
    u.billetera = d; u.billeteraDesde = ahora(); if (cambio) { u.retirosDesde = Math.max(u.retirosDesde || 0, ahora() + C.BLOQUEO_BILLETERA_MS); u.retirosMotivo = 'billetera'; }
    guardarYa();
    return { ok: true, billetera: d, bloqueoHasta: cambio ? u.retirosDesde : null };
  }
  function ponerIdentidad(u, b, paises) {
    if (u.kyc) return { error: 'Tus datos ya están registrados; para corregirlos escribe a soporte' };
    const nombre = String(b.nombre || '').trim().replace(/\s+/g, ' '), doc = String(b.documento || '').trim().toUpperCase(), tipo = String(b.tipoDoc || '');
    if (!/^[\p{L}][\p{L} .'-]{4,79}$/u.test(nombre) || nombre.split(' ').length < 2) return { error: 'Escribe tu nombre completo (nombre y apellido)' };
    if (!['CC', 'CE', 'PASAPORTE', 'CI', 'DNI', 'OTRO'].includes(tipo)) return { error: 'Elige el tipo de documento' };
    if (!/^[A-Z0-9.-]{4,20}$/.test(doc)) return { error: 'Número de documento inválido' };
    if (!paises.includes(b.pais)) return { error: 'Elige tu país de residencia' };
    u.kyc = { nombre, tipoDoc: tipo, documento: doc, pais: b.pais, t: ahora() };
    if (u.pais !== b.pais) u.paisDeclarado = u.pais;
    u.pais = b.pais; u.paisEstado = 'kyc';
    guardarYa();
    return { ok: true };
  }

  /** Retiro: sale del saldo al momento (queda por pagar) y Rafael lo paga desde el panel con el hash de la transferencia. */
  function pedirRetiro(u, monto, disponible, asiento) {
    const m = R.r2(Number(monto));
    if (u.suspendido) return { error: 'Tu cuenta está suspendida: escribe a soporte' };
    if (!u.kyc) return { error: 'Antes del primer retiro completa tus datos (nombre y documento)' };
    if (!u.billetera) return { error: 'Primero registra tu billetera de Polygon para recibir' };
    if (u.retirosDesde && ahora() < u.retirosDesde) return { error: (u.retirosMotivo === 'clave' ? 'Se restableció tu contraseña' : 'Cambiaste tu billetera') + ': por seguridad los retiros se reanudan el ' + new Date(u.retirosDesde).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' };
    if (!(m >= C.RET_MIN)) return { error: 'El retiro mínimo es ' + C.RET_MIN + ' USD' };
    if (m > disponible) return { error: 'No tienes ese saldo disponible' };
    const r = { id: 'r' + ahora().toString(36) + Math.floor(Math.random() * 1e6).toString(36), usuario: u.id, monto: m, comision: C.RET_COMISION, recibe: R.r2(m - C.RET_COMISION), billetera: u.billetera, t: ahora(), estado: 'pendiente' };
    asiento('Retiro solicitado ' + r.id, [{ cuenta: 'pasivo:custodia:' + u.id, debe: m }, { cuenta: 'pasivo:retiros_por_pagar', haber: m }], { usuario: u.id, retiro: r.id });
    u.saldo = R.r2(u.saldo - m);
    K.retiros.push(r); guardarYa();
    return { ok: true, retiro: r };
  }
  function resolverRetiro(id, accion, txhash, nota, asiento, usuarios) {
    const r = K.retiros.find(x => x.id === id);
    if (!r || r.estado !== 'pendiente') return { error: 'Ese retiro no está pendiente' };
    const u = usuarios[r.usuario];
    if (accion === 'pagado') {
      const h = String(txhash || '').trim().toLowerCase();
      if (!esHash(h)) return { error: 'Pega el hash de la transferencia que hiciste (0x + 64 caracteres)' };
      if (K.retiros.some(x => x.txhash === h)) return { error: 'Ese hash ya se usó en otro retiro' };
      asiento('Retiro pagado ' + r.id, [{ cuenta: 'pasivo:retiros_por_pagar', debe: r.monto }, { cuenta: 'activo:billetera_polygon', haber: r.recibe }, { cuenta: 'ingreso:comision_retiro', haber: r.comision, usuario: r.usuario, pais: u ? u.pais : 'OTRO', origen: R.origenDe(u ? u.pais : 'OTRO') }],
        { usuario: r.usuario, retiro: r.id, txhash: h });
      r.estado = 'pagado'; r.txhash = h; r.resuelto = ahora();
    } else if (accion === 'rechazado') {
      if (String(nota || '').trim().length < 5) return { error: 'Escribe el motivo del rechazo (lo ve el jugador)' };
      asiento('Retiro rechazado ' + r.id, [{ cuenta: 'pasivo:retiros_por_pagar', debe: r.monto }, { cuenta: 'pasivo:custodia:' + r.usuario, haber: r.monto }], { usuario: r.usuario, retiro: r.id });
      if (u) u.saldo = R.r2(u.saldo + r.monto);
      r.estado = 'rechazado'; r.nota = String(nota).trim().slice(0, 200); r.resuelto = ahora();
    } else return { error: 'Acción inválida' };
    guardarYa();
    return { ok: true, retiro: r };
  }
  /** Revisión manual de un depósito que llegó con otro monto: Rafael lo acredita (a quien lo pegó) o lo descarta. */
  function resolverRevision(id, accion, nota, usuarios, acreditar) {
    const x = K.revision.find(v => v.id === id && v.estado === 'pendiente');
    if (!x) return { error: 'No está en revisión' };
    const txhash = x.txhash;
    if (K.depositos[txhash] && K.depositos[txhash].estado === 'acreditado') return { error: 'Ya fue acreditado' };
    if (accion === 'acreditar') {
      const u = usuarios[x.usuario]; if (!u) return { error: 'Usuario no encontrado' };
      K.depositos[txhash] = { txhash, usuario: u.id, monto: x.monto, tokens: x.tokens, t: ahora(), estado: 'acreditado', manual: true, nota: String(nota || '').slice(0, 200) };
      acreditar(u, x.monto, 'Depósito Polygon (revisión manual) ' + txhash.slice(0, 10) + '…', { txhash, manual: true });
      x.estado = 'acreditado';
      for (const o of K.revision) if (o !== x && o.txhash === txhash && o.estado === 'pendiente') { o.estado = 'acreditado_a_otro'; o.resuelto = ahora(); }
    } else if (accion === 'descartar') { if (String(nota || '').trim().length < 5) return { error: 'Escribe el motivo' }; x.estado = 'descartado'; x.nota = String(nota).slice(0, 200); }
    else return { error: 'Acción inválida' };
    x.resuelto = ahora(); guardarYa();
    return { ok: true };
  }
  function vistaJugador(u) {
    const t = ahora();
    return { direccion: destino(), billetera: u.billetera || null, retirosDesde: u.retirosDesde && u.retirosDesde > t ? u.retirosDesde : null, kyc: !!u.kyc,
      minRetiro: C.RET_MIN, comisionRetiro: C.RET_COMISION,
      intenciones: K.intenciones.filter(i => i.usuario === u.id && i.estado === 'abierta' && i.vence > t).map(vistaIntencion),
      depositos: Object.values(K.depositos).filter(d => d.usuario === u.id).sort((a, b) => b.t - a.t).slice(0, 10).map(d => ({ monto: d.monto, txhash: d.txhash, t: d.t })),
      revision: K.revision.filter(d => d.usuario === u.id).slice(-5).map(d => ({ monto: d.monto, txhash: d.txhash, estado: d.estado, t: d.t })),
      retiros: K.retiros.filter(r => r.usuario === u.id).slice(-10).reverse().map(r => ({ id: r.id, monto: r.monto, recibe: r.recibe, estado: r.estado, txhash: r.txhash || null, nota: r.nota || null, t: r.t })) };
  }
  function vistaAdmin(usuarios) {
    const al = id => (usuarios[id] || {}).alias || id;
    return { direccion: destino(),
      pendientes: K.retiros.filter(r => r.estado === 'pendiente').map(r => ({ ...r, alias: al(r.usuario), kyc: (usuarios[r.usuario] || {}).kyc || null, pais: (usuarios[r.usuario] || {}).pais })),
      retiros: K.retiros.slice(-50).reverse().map(r => ({ ...r, alias: al(r.usuario) })),
      depositos: Object.values(K.depositos).sort((a, b) => b.t - a.t).slice(0, 50).map(d => ({ ...d, alias: al(d.usuario) })),
      revision: K.revision.filter(x => x.estado === 'pendiente').map(x => ({ ...x, alias: al(x.usuario),
        otros: K.revision.filter(o => o.txhash === x.txhash && o.estado === 'pendiente' && o !== x).map(o => al(o.usuario)) })) };
  }
  return { pedirDeposito, confirmarDeposito, ponerBilletera, ponerIdentidad, pedirRetiro, resolverRetiro, resolverRevision, vistaJugador, vistaAdmin, destino, destinos };
}

module.exports = { crearCajero, crearCadena, C, TOKENS, TRANSFER, esDir, esHash };
