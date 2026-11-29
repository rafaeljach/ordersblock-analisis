'use strict';
// v6 · Dinero real: cuentas con correo y contraseña, cajero en Polygon (cadena simulada), práctica con bots sin dinero,
// sala con dinero solo entre personas, retiros con datos de identidad y libro que cuadra.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { crearServidor } = require('../server');
const { crearCadena, TRANSFER } = require('../cajero');

let ok = 0, mal = 0;
function eq(n, a, b) { const s = JSON.stringify(a) === JSON.stringify(b); if (s) ok++; else { mal++; console.log('FALLA ' + n + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); } }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyg_caj_')), archivo = path.join(dir, 'datos.json');
let T = Date.parse('2026-11-30T15:00:00Z');
const precio = { BTC: 90000, ORO: 2650 };
const DEST = '0x' + 'ab'.repeat(20), USDT = '0xc2132d05d31c914a87c6611c10748aeb04b58e8f', OTRO_TOKEN = '0x' + '11'.repeat(20);
const H = n => '0x' + String(n).padStart(64, '0');
// Cadena simulada: hash -> { pagos: [{token, de, a, micro}], conf, status, hb (hora del bloque) }. tx() la fecha con el reloj del servidor.
const txs = {};
let lecturas = 0;
const tx = (pagos, conf) => { T += 15e3; return { conf: conf === undefined ? 40 : conf, pagos, hb: T }; };   // el pago entra al bloque 15 s después de pedir el depósito
const cadena = { async leer(h, destinos) {
  lecturas++;
  await new Promise(r => setTimeout(r, 30));          // la red tarda: deja que dos peticiones se crucen
  const x = txs[h]; if (!x) return { ok: false, reintentar: true, error: 'La transacción todavía no aparece en Polygon.' };
  if (x.status === 0) return { ok: false, error: 'Esa transacción falló en la red: no movió fondos' };
  const pagos = x.pagos.filter(p => [].concat(destinos).includes(p.a) && [USDT].includes(p.token)).map(p => ({ token: 'USDT', de: p.de, a: p.a, micro: p.micro }));
  return { ok: true, pagos, confirmaciones: x.conf, horaBloque: x.hb };
} };
function pedir(port, ruta, cuerpo, hdr = {}) {
  return new Promise((ok, mal) => {
    const data = cuerpo ? JSON.stringify(cuerpo) : '';
    const r = http.request({ host: '127.0.0.1', port, method: cuerpo === undefined ? 'GET' : 'POST', path: ruta, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...hdr } }, res => {
      let s = ''; res.on('data', c => s += c); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) {} ok({ status: res.statusCode, j }); });
    });
    r.on('error', mal); r.end(data);
  });
}

(async () => {
  let s = crearServidor({ modoPrecios: 'manual', ahora: () => T, log: () => {}, archivo, adminKey: 'clave-test', nBots: 2, dinero: 'real', cadena, apiKeyAnalizador: '' });
  let port = await s.iniciar(0);
  const empujar = () => { for (const a of ['BTC', 'ORO']) s.precios.tick(a, precio[a], T, 'test'); };
  for (let i = 40; i > 0; i--) { const tt = T - i * 60e3; s.precios.tick('BTC', precio.BTC + i, tt, 'test'); s.precios.tick('ORO', precio.ORO + i / 10, tt, 'test'); }
  empujar();
  const P = (ruta, b, tok) => { T += 150; return pedir(port, '/api/' + ruta, b || {}, tok ? { 'x-token': tok } : {}); };   // 150 ms entre peticiones (tope de 10 por segundo)
  const A = (ruta, b) => pedir(port, '/api/admin/' + ruta, b, { 'x-admin-key': 'clave-test' });

  // ── Cuentas ──
  eq('C1 sin correo no hay cuenta', (await P('registro', { alias: 'Ana', pais: 'CO', mayor18: true, clave: 'clave-segura-1' })).j.error, 'Escribe un correo válido: con él recuperas tu cuenta en otro teléfono');
  eq('C2 contraseña corta', (await P('registro', { alias: 'Ana', pais: 'CO', mayor18: true, email: 'ana@x.co', clave: 'corta' })).j.error, 'La contraseña debe tener al menos 8 caracteres');
  const tk = {};
  for (const [a, p] of [['Ana', 'CO'], ['Beto', 'VE'], ['Caro', 'CO']]) tk[a] = (await P('registro', { alias: a, pais: p, mayor18: true, email: a.toLowerCase() + '@x.co', clave: 'clave-segura-' + a })).j.token;
  eq('C3 tres cuentas', Object.values(tk).every(Boolean), true);
  eq('C4 correo repetido', (await P('registro', { alias: 'Ana2', pais: 'CO', mayor18: true, email: 'ANA@x.co', clave: 'clave-segura-1' })).j.error, 'Ese correo ya tiene cuenta: entra con tu contraseña');
  eq('C5 con dinero real nadie empieza con saldo', Object.values(s.S.usuarios).filter(u => !u.bot).every(u => u.saldo === 0), true);
  eq('C6 la contraseña no se guarda en claro', JSON.stringify(s.S.usuarios).includes('clave-segura-Ana'), false);
  eq('C7 contraseña errada', (await P('entrar', { email: 'ana@x.co', clave: 'otra-clave-1' })).j.error, 'Correo o contraseña incorrectos');
  const ent = await P('entrar', { email: 'Ana@X.co', clave: 'clave-segura-Ana' });
  eq('C8 entra con su correo (sin importar mayúsculas)', ent.status === 200 && !!ent.j.token, true);
  eq('C9 la sesión anterior queda cerrada', (await P('cajero', {}, tk.Ana)).status, 401);
  tk.Ana = ent.j.token;
  for (let i = 0; i < 6; i++) eq('C9b entrar bien no gasta el cupo de intentos', (await P('entrar', { email: 'caro@x.co', clave: 'clave-segura-Caro' })).status, 200);
  tk.Caro = (await P('entrar', { email: 'caro@x.co', clave: 'clave-segura-Caro' })).j.token;
  for (let i = 0; i < 10; i++) await P('entrar', { email: 'beto@x.co', clave: 'mala-clave-' + i });
  eq('C10 tras 10 fallos con un correo se bloquea un rato', (await P('entrar', { email: 'beto@x.co', clave: 'clave-segura-Beto' })).status, 429);
  eq('C10b (supervisor) pero desde otra conexión la dueña entra: un tercero no la deja afuera', (await pedir(port, '/api/entrar', { email: 'beto@x.co', clave: 'clave-segura-Beto' }, { 'cf-connecting-ip': '8.8.4.4' })).status, 200);
  T += 16 * 60e3; empujar();
  eq('C11 pasado el bloqueo entra', (await P('entrar', { email: 'beto@x.co', clave: 'clave-segura-Beto' })).status, 200);
  tk.Beto = (await P('entrar', { email: 'beto@x.co', clave: 'clave-segura-Beto' })).j.token;

  // ── Sin saldo ──
  eq('S1 sala con dinero sin saldo', (await P('buscar', { modo: 'sala' }, tk.Ana)).j.error, 'Saldo insuficiente: deposita en el cajero para jugar');
  eq('S2 práctica sin saldo disponible', (await P('buscar', { modo: 'practica' }, tk.Ana)).j.error, 'Para practicar necesitas tener al menos 5 USD de saldo disponible');
  eq('S3 el panel no recarga con dinero real', (await A('recargar', { alias: 'Ana', monto: 10 })).j.error, 'Con dinero real no hay recargas del panel: los saldos entran por el cajero');

  // ── Depósitos ──
  eq('D1 sin billetera de depósitos configurada', (await P('deposito/pedir', { monto: 10 }, tk.Ana)).j.error, 'Los depósitos todavía no están habilitados');
  eq('D2 el panel rechaza una dirección inválida', (await A('billetera', { direccion: '0x123' })).status, 400);
  eq('D3 el panel pone la billetera de depósitos', (await A('billetera', { direccion: DEST.toUpperCase().replace('0X', '0x') })).j.direccion, DEST);
  eq('D4 monto fuera de rango', (await P('deposito/pedir', { monto: 0.5 }, tk.Ana)).j.error, 'El depósito va de 1 a 2000 USD (en números enteros)');
  const d1 = (await P('deposito/pedir', { monto: 10 }, tk.Ana)).j;
  eq('D5 el depósito trae centavos propios (10.01 a 10.99) y la dirección', d1.ok && d1.deposito.monto > 10 && d1.deposito.monto < 11 && d1.direccion === DEST && d1.red === 'Polygon', true);
  const d2 = (await P('deposito/pedir', { monto: 10 }, tk.Beto)).j;
  eq('D6 dos depósitos de 10 nunca tienen los mismos centavos', d1.deposito.monto !== d2.deposito.monto, true);
  const m6 = x => Math.round(x * 1e6);
  // Beto mira la cadena y pega el hash del depósito de Ana: no coincide con SU monto -> revisión, no se le acredita
  txs[H(1)] = tx([{ token: USDT, de: '0x' + '01'.repeat(20), a: DEST, micro: m6(d1.deposito.monto) }]);
  const robo = (await P('deposito/confirmar', { txhash: H(1) }, tk.Beto)).j;
  eq('D7 (supervisor) Beto pega primero el hash de Ana: no se le acredita NI queda en revisión a su nombre', robo.error === 'Esa transacción no corresponde a ninguno de tus depósitos' && !robo.revision &&
    s.S.usuarios[Object.keys(s.S.usuarios).find(k => s.S.usuarios[k].alias === 'Beto')].saldo === 0 && (await A('resumen')).j.cajero.revision.length === 0, true);
  const p1 = Promise.all([P('deposito/confirmar', { txhash: H(1) }, tk.Ana), P('deposito/confirmar', { txhash: H(1).toUpperCase().replace('0X', '0x') }, tk.Ana)]);
  const [ca, cb] = await p1;
  eq('D8 dos confirmaciones a la vez del mismo hash: una acredita, la otra no', [ca.j.ok === true, cb.j.ok === true].filter(Boolean).length, 1);
  const ana = () => s.S.usuarios[Object.keys(s.S.usuarios).find(k => s.S.usuarios[k].alias === 'Ana')];
  eq('D9 Ana recibe exactamente su monto', ana().saldo, d1.deposito.monto);
  eq('D10 el mismo hash no se acredita dos veces', (await P('deposito/confirmar', { txhash: H(1) }, tk.Ana)).j.error, 'Ese depósito ya se acreditó en tu cuenta');
  eq('D11 hash inválido', (await P('deposito/confirmar', { txhash: '0x12' }, tk.Ana)).j.error, 'El hash de la transacción empieza por 0x y tiene 66 caracteres');
  eq('D12 hash que aún no aparece: reintentar', (await P('deposito/confirmar', { txhash: H(99) }, tk.Beto)).j.reintentar, true);
  eq('D12b hash sin 0x (Tron, o Polygon mal copiado): lo explica en palabras', /le falta el 0x/.test((await P('deposito/confirmar', { txhash: 'ab'.repeat(32) }, tk.Beto)).j.error), true);
  txs[H(2)] = tx([{ token: USDT, de: '0x02' + '0'.repeat(38), a: DEST, micro: m6(d2.deposito.monto) }], 5);
  eq('D13 con pocas confirmaciones espera', /confirmaciones/.test((await P('deposito/confirmar', { txhash: H(2) }, tk.Beto)).j.error), true);
  txs[H(3)] = tx([{ token: USDT, de: '0x03' + '0'.repeat(38), a: '0x' + 'cd'.repeat(20), micro: m6(d2.deposito.monto) }], 50);
  eq('D14 un pago a otra dirección no cuenta', /no envió USDT ni USDC/.test((await P('deposito/confirmar', { txhash: H(3) }, tk.Beto)).j.error), true);
  txs[H(4)] = tx([{ token: OTRO_TOKEN, de: '0x04' + '0'.repeat(38), a: DEST, micro: m6(d2.deposito.monto) }], 50);
  eq('D15 otra moneda no cuenta', /no envió USDT ni USDC/.test((await P('deposito/confirmar', { txhash: H(4) }, tk.Beto)).j.error), true);
  txs[H(5)] = { status: 0 };
  eq('D16 transacción fallida', (await P('deposito/confirmar', { txhash: H(5) }, tk.Beto)).j.error, 'Esa transacción falló en la red: no movió fondos');
  txs[H(2)].conf = 31;
  eq('D17 con las confirmaciones, Beto recibe su depósito', (await P('deposito/confirmar', { txhash: H(2) }, tk.Beto)).j.monto, d2.deposito.monto);
  // el depósito vence a las 3 h, pero si la transferencia se hizo a tiempo todavía se puede confirmar después
  const d3 = (await P('deposito/pedir', { monto: 6 }, tk.Caro)).j;
  T += 30 * 60e3; txs[H(6)] = tx([{ token: USDT, de: '0x06' + '0'.repeat(38), a: DEST, micro: m6(d3.deposito.monto) }], 99);
  T += 4 * 3600e3; empujar();
  // (supervisor) un pago viejo sin reclamar no se lo lleva otro aunque pida depósitos hasta que le salgan los mismos centavos
  const pedidosBeto = []; for (let k = 0; k < 3; k++) pedidosBeto.push((await P('deposito/pedir', { monto: 6 }, tk.Beto)).j);
  eq('D17b los centavos de Caro siguen reservados tras vencer: a Beto no le sale su mismo monto', pedidosBeto.every(x => x.ok && x.deposito.monto !== d3.deposito.monto), true);
  // aun forzando que Beto tenga una intención con el mismo monto, pedida DESPUÉS del pago, no le sirve
  const beto = () => s.S.usuarios[Object.keys(s.S.usuarios).find(k => s.S.usuarios[k].alias === 'Beto')];
  s.S.cajero.intenciones.push({ id: 'forzada', usuario: beto().id, monto: d3.deposito.monto, a: DEST, t: T, vence: T + 3 * 3600e3, estado: 'abierta' });
  eq('D17c un pago anterior a la intención no se acredita a quien la pidió después', (await P('deposito/confirmar', { txhash: H(6) }, tk.Beto)).j.error, 'Esa transacción no corresponde a ninguno de tus depósitos');
  eq('D18 el depósito de Caro, vencido, se confirma porque pagó a tiempo', (await P('deposito/confirmar', { txhash: H(6) }, tk.Caro)).j.monto, d3.deposito.monto);
  // (supervisor) pesca: llega un monto que no es de nadie y alguien pide un depósito de ese monto mirando la cadena (o el mempool)
  txs[H(11)] = tx([{ token: USDT, de: '0x0b' + '0'.repeat(38), a: DEST, micro: 29410000 }]);
  s.S.cajero.intenciones.push({ id: 'pesca', usuario: beto().id, monto: 29.41, a: DEST, t: txs[H(11)].hb - 5e3, vence: txs[H(11)].hb + 3 * 3600e3, estado: 'abierta' });
  const pesca = (await P('deposito/confirmar', { txhash: H(11) }, tk.Beto)).j;
  eq('D18a una intención pedida menos de 10 s antes del bloque no acredita (queda en revisión)', !pesca.ok && pesca.revision === true, true);
  // revisión manual: llega un monto que no es de nadie; lo pegan dos personas; Rafael se lo da a quien corresponde
  txs[H(7)] = tx([{ token: USDT, de: '0x07' + '0'.repeat(38), a: DEST, micro: 9500000 }]);
  const rv1 = (await P('deposito/confirmar', { txhash: H(7) }, tk.Caro)).j, rv2 = (await P('deposito/confirmar', { txhash: H(7) }, tk.Beto)).j;
  eq('D18b monto que no es de nadie: revisión para cada quien lo pegó, sin bloquear al otro', rv1.revision && rv2.revision, true);
  { const pz = (await A('resumen')).j.cajero.revision.find(x => x.txhash === H(11)); await A('revision', { id: pz.id, accion: 'descartar', nota: 'pesca de prueba' }); }
  let rvs = (await A('resumen')).j.cajero.revision;
  eq('D18c el panel muestra quién lo envió y que lo pegaron dos', rvs.length === 2 && rvs.every(x => x.de[0] === '0x07' + '0'.repeat(38) && x.otros.length === 1 && x.id), true);
  eq('D18d descartar pide motivo', (await A('revision', { id: rvs[0].id, accion: 'descartar', nota: '' })).status, 400);
  const deCaro = rvs.find(x => x.alias === 'Caro');
  const saldoCaro = s.S.usuarios[Object.keys(s.S.usuarios).find(k => s.S.usuarios[k].alias === 'Caro')].saldo;
  eq('D18e Rafael lo acredita a Caro', (await A('revision', { id: deCaro.id, accion: 'acreditar' })).j.ok, true);
  eq('D18f Caro recibe 9.50 y la revisión de Beto se cierra sola', s.S.usuarios[Object.keys(s.S.usuarios).find(k => s.S.usuarios[k].alias === 'Caro')].saldo === Math.round((saldoCaro + 9.5) * 100) / 100 && (await A('resumen')).j.cajero.revision.length === 0, true);
  const cj = (await P('cajero', {}, tk.Ana)).j;
  eq('D19 el cajero del jugador muestra su depósito', cj.cajero.depositos.length === 1 && cj.cajero.depositos[0].monto === d1.deposito.monto && cj.cajero.direccion === DEST, true);
  eq('D20 lecturas a la cadena: ninguna de más por la confirmación doble (una por confirmación hecha)', lecturas <= 15, true);

  // ── Práctica (sin dinero, con bots) y sala (solo personas) ──
  eq('P1 con 5 USD o más disponibles ya puede practicar', (await P('buscar', { modo: 'practica' }, tk.Ana)).j.modo, 'practica');
  T += 16e3; empujar(); s.ciclo();
  const pr = Object.values(s.S.partidas).find(p => p.jugadores.some(j => j.alias === 'Ana'));
  eq('P2 sola en la práctica, a los 15 s juega con un bot', !!pr && pr.modo === 'practica' && pr.jugadores.some(j => s.S.usuarios[j.id].bot), true);
  eq('P3 la práctica no le cobró nada', ana().saldo, d1.deposito.monto);
  const libroAntes = s.S.libro.length;
  T = pr.tFin + 1000; empujar(); s.ciclo();
  eq('P4 la práctica terminó sin un solo asiento ni premio', pr.estado === 'terminada' && s.S.libro.length === libroAntes && ana().saldo === d1.deposito.monto && ana().stats.jugadas === 0 && ana().statsP.jugadas === 1, true);
  // Sala con dinero: Ana sola espera y NUNCA juega con un bot
  eq('P5 Ana busca la sala con dinero', (await P('buscar', { modo: 'sala' }, tk.Ana)).j.modo, 'sala');
  T += 60e3; empujar(); s.ciclo();
  eq('P6 un minuto sola en la sala con dinero: sigue esperando, sin bot', Object.values(s.S.partidas).filter(p => p.estado === 'en_curso' && p.modo === 'sala').length === 0 && s.S.cola.some(c => c.modo === 'sala'), true);
  eq('P6b su inscripción queda reservada mientras espera', (await P('cajero', {}, tk.Ana)).j.disponible, Math.round((d1.deposito.monto - 5) * 100) / 100);
  await P('buscar', { modo: 'sala' }, tk.Beto);
  T += 16e3; empujar(); s.ciclo();
  const ps = Object.values(s.S.partidas).find(p => p.estado === 'en_curso' && p.modo === 'sala');
  eq('P7 Ana y Beto juegan la sala con dinero, sin bots', !!ps && ps.jugadores.length === 2 && ps.jugadores.every(j => !s.S.usuarios[j.id].bot), true);
  eq('P8 se cobraron 5 USD a cada uno', ana().saldo, Math.round((d1.deposito.monto - 5) * 100) / 100);
  let r = await P('orden', { partida: ps.id, accion: 'abrir', dir: 1, pct: 50 }, tk.Ana); eq('P9 Ana opera', r.j.ok, true);
  r = await P('orden', { partida: ps.id, accion: 'abrir', dir: -1, pct: 50 }, tk.Beto); eq('P9b Beto opera', r.j.ok, true);
  precio.BTC += 400; precio.ORO += 12;
  T = ps.tFin + 1000; empujar(); s.ciclo();
  eq('P10 la sala terminó con ganador', ps.estado === 'terminada' && !!ps.resultado.ganador, true);
  const gan = s.S.usuarios[ps.resultado.ganador];
  eq('P11 el ganador cobra el pozo de 9 USD', ps.resultado.pagos[gan.id], 9);
  eq('P12 el libro cuadra con dinero real', (await A('resumen')).j.cuadre.cuadra, true);

  // ── Retiros ──
  eq('R1 sin datos de identidad no hay retiro', (await P('retiro', { monto: 2 }, tk.Ana)).j.error, 'Antes del primer retiro completa tus datos (nombre y documento)');
  eq('R2 nombre incompleto', (await P('identidad', { nombre: 'Ana', tipoDoc: 'CC', documento: '1234567', pais: 'CO' }, tk.Ana)).j.error, 'Escribe tu nombre completo (nombre y apellido)');
  eq('R3 datos completos', (await P('identidad', { nombre: 'Ana María Pérez', tipoDoc: 'CC', documento: '1.234.567', pais: 'CO' }, tk.Ana)).j.ok, true);
  eq('R4 los datos no se cambian desde la app', (await P('identidad', { nombre: 'Otra Persona', tipoDoc: 'CC', documento: '999999', pais: 'VE' }, tk.Ana)).j.error, 'Tus datos ya están registrados; para corregirlos escribe a soporte');
  eq('R5 sin billetera de retiro', (await P('retiro', { monto: 2 }, tk.Ana)).j.error, 'Primero registra tu billetera de Polygon para recibir');
  eq('R6 no puede usar la dirección de depósitos de la casa', (await P('billetera', { direccion: DEST }, tk.Ana)).j.error, 'Esa es la dirección de depósitos de Compite y gana: pon la tuya');
  const W1 = '0x' + 'a1'.repeat(20), W2 = '0x' + 'b2'.repeat(20);
  eq('R7 registra su billetera', (await P('billetera', { direccion: W1 }, tk.Ana)).j.billetera, W1);
  eq('R8 retiro menor al mínimo', (await P('retiro', { monto: 0.3 }, tk.Ana)).j.error, 'El retiro mínimo es 0.5 USD');
  eq('R9 retiro mayor que su saldo', (await P('retiro', { monto: 999 }, tk.Ana)).j.error, 'No tienes ese saldo disponible');
  const saldoA = ana().saldo;
  const rt = (await P('retiro', { monto: 2 }, tk.Ana)).j;
  eq('R10 retiro de 2: recibe 1.6 (comisión 0.4) y sale del saldo al momento', rt.ok && rt.retiro.recibe === 1.6 && rt.retiro.comision === 0.4 && ana().saldo === Math.round((saldoA - 2) * 100) / 100 && rt.retiro.billetera === W1, true);
  eq('R11 pagar pide el hash de la transferencia', (await A('retiro', { id: rt.retiro.id, accion: 'pagado', txhash: 'x' })).status, 400);
  eq('R12 Rafael lo paga con el hash', (await A('retiro', { id: rt.retiro.id, accion: 'pagado', txhash: H(777) })).j.retiro.estado, 'pagado');
  eq('R13 no se paga dos veces', (await A('retiro', { id: rt.retiro.id, accion: 'pagado', txhash: H(778) })).j.error, 'Ese retiro no está pendiente');
  const rt2 = (await P('retiro', { monto: 1 }, tk.Ana)).j;
  eq('R14 el mismo hash no sirve para dos retiros', (await A('retiro', { id: rt2.retiro.id, accion: 'pagado', txhash: H(777) })).j.error, 'Ese hash ya se usó en otro retiro');
  const s2 = ana().saldo;
  eq('R15 rechazar pide motivo', (await A('retiro', { id: rt2.retiro.id, accion: 'rechazado', nota: '' })).status, 400);
  eq('R16 rechazado: el dinero vuelve al saldo', (await A('retiro', { id: rt2.retiro.id, accion: 'rechazado', nota: 'Billetera en revisión' })).j.ok === true && ana().saldo === Math.round((s2 + 1) * 100) / 100, true);
  eq('R17 cambiar la billetera bloquea los retiros 48 h', (await P('billetera', { direccion: W2 }, tk.Ana)).j.bloqueoHasta > T, true);
  eq('R18 bloqueado', /Cambiaste tu billetera/.test((await P('retiro', { monto: 1 }, tk.Ana)).j.error), true);
  T += 48 * 3600e3 + 60e3; empujar();
  eq('R19 a las 48 h vuelve a retirar', (await P('retiro', { monto: 1 }, tk.Ana)).j.ok, true);
  const adm = (await A('resumen')).j;
  eq('R20 el libro cuadra después de depósitos, sala, retiros pagados, rechazados y pendientes', adm.cuadre.cuadra && adm.cuadre.descuadres.length === 0, true);
  eq('R21 la comisión de retiro cuenta como ingreso nacional (Ana es de CO)', adm.ingresos.nacional.comision_retiro, 0.4);
  eq('R22 el panel ve el retiro pendiente con los datos de identidad', adm.cajero.pendientes.length === 1 && adm.cajero.pendientes[0].kyc.nombre === 'Ana María Pérez', true);
  eq('R23 el panel no muestra contraseñas ni correos completos', JSON.stringify(adm).includes('clave-segura') || /ana@x\.co/.test(JSON.stringify(adm.usuariosLista)), false);
  const saldos = Object.fromEntries(Object.values(s.S.usuarios).map(u => [u.id, u.saldo]));

  // ── Persistencia: se apaga y se prende con el mismo archivo ──
  s.parar();
  eq('X1 copia del día al lado del archivo', fs.readdirSync(dir).some(f => /^datos\.json\.\d{4}-\d{2}-\d{2}$/.test(f)), true);
  s = crearServidor({ modoPrecios: 'manual', ahora: () => T, log: () => {}, archivo, adminKey: 'clave-test', nBots: 2, dinero: 'real', cadena, apiKeyAnalizador: '' });
  port = await s.iniciar(0); empujar();
  eq('X2 al reiniciar, los saldos son los mismos', Object.values(s.S.usuarios).every(u => saldos[u.id] === u.saldo), true);
  eq('X3 y la sesión sigue', (await P('cajero', {}, tk.Ana)).status, 200);
  eq('X4 y el depósito acreditado sigue sin poder repetirse', (await P('deposito/confirmar', { txhash: H(2) }, tk.Beto)).j.error, 'Ese depósito ya se acreditó en tu cuenta');
  eq('X5 y el libro sigue cuadrando', (await A('resumen')).j.cuadre.cuadra, true);
  s.parar();

  // ── Lector real de la cadena (formato JSON-RPC de Polygon) con un nodo caído ──
  const llamadas = [];
  const rec = { status: '0x1', blockNumber: '0x100', logs: [
    { address: USDT.toUpperCase().replace('0X', '0x'), topics: [TRANSFER, '0x' + '0'.repeat(24) + '01'.repeat(20), '0x' + '0'.repeat(24) + DEST.slice(2)], data: '0x' + (10370000).toString(16) },
    { address: OTRO_TOKEN, topics: [TRANSFER, '0x' + '0'.repeat(24) + '01'.repeat(20), '0x' + '0'.repeat(24) + DEST.slice(2)], data: '0x' + (5e6).toString(16) },
    { address: USDT, topics: [TRANSFER, '0x' + '0'.repeat(24) + '01'.repeat(20), '0x' + '0'.repeat(24) + 'cd'.repeat(20)], data: '0x' + (7e6).toString(16) }] };
  const fetchFalso = async (u, o) => { const b = JSON.parse(o.body); llamadas.push(u + ' ' + b.method); if (u.includes('caido')) throw new Error('ECONNREFUSED');
    if (u.includes('atrasado') && b.method === 'eth_getTransactionReceipt') return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result: null }) };
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result: b.method === 'eth_getTransactionReceipt' ? rec : b.method === 'eth_getBlockByNumber' ? { timestamp: '0x6762a3c0' } : '0x11f' }) }; };
  const cad = crearCadena({ fetchFn: fetchFalso, rpc: ['https://caido.example', 'https://bueno.example'] });
  const lr = await cad.leer(H(9), DEST);
  eq('L1 suma solo USDT/USDC hacia la dirección de depósitos (10.37), ignora otra moneda y otro destino', lr.ok && lr.pagos.length === 1 && lr.pagos[0].micro === 10370000 && lr.pagos[0].token === 'USDT', true);
  eq('L2 confirmaciones = bloque actual − bloque de la transacción + 1', lr.confirmaciones, 0x11f - 0x100 + 1);
  eq('L3 con el primer nodo caído usa el segundo', llamadas.some(l => l.startsWith('https://bueno.example')), true);
  eq('L3b trae la hora del bloque', lr.horaBloque, 0x6762a3c0 * 1000);
  const cad3 = crearCadena({ fetchFn: fetchFalso, rpc: ['https://atrasado.example', 'https://bueno.example'] });
  eq('L3c un nodo atrasado que no conoce la transacción: pregunta al otro', (await cad3.leer(H(9), DEST)).pagos.length, 1);
  const cad2 = crearCadena({ fetchFn: async (u, o) => ({ ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result: JSON.parse(o.body).method === 'eth_getTransactionReceipt' ? { ...rec, status: '0x0' } : '0x11f' }) }), rpc: ['https://x.example'] });
  eq('L4 transacción revertida', (await cad2.leer(H(9), DEST)).error, 'Esa transacción falló en la red: no movió fondos');

  // ── (supervisores) Modo prueba: sin cajero; el panel sí recarga; el modo real no arranca sobre datos de la prueba ──
  {
    const ap = path.join(dir, 'prueba.json');
    const sp = crearServidor({ modoPrecios: 'manual', ahora: () => T, log: () => {}, archivo: ap, adminKey: 'clave-test', nBots: 0, dinero: 'prueba', cadena });
    const pp = await sp.iniciar(0);
    const Q = (r, b, t) => { T += 150; return pedir(pp, '/api/' + r, b || {}, t ? { 'x-token': t } : {}); }, QA = (r, b) => pedir(pp, '/api/admin/' + r, b, { 'x-admin-key': 'clave-test' });
    const t1 = (await Q('registro', { alias: 'Pru', pais: 'CO', mayor18: true, email: 'pru@x.co', clave: 'clave-segura-1' })).j.token;
    eq('M1 prueba: no se pide depósito', (await Q('deposito/pedir', { monto: 10 }, t1)).j.error, 'En la prueba no hay depósitos ni retiros: el saldo es ficticio');
    eq('M2 prueba: no se pide retiro', (await Q('retiro', { monto: 5 }, t1)).j.error, 'En la prueba no hay depósitos ni retiros: el saldo es ficticio');
    eq('M3 prueba: el panel no pone billetera de depósitos', (await QA('billetera', { direccion: DEST })).status, 400);
    eq('M4 prueba: el cajero dice que es prueba', (await Q('cajero', {}, t1)).j.cajero.prueba, true);
    eq('M5 prueba: el panel sí recarga +50 (la variable del panel ya no tapa el modo)', (await QA('recargar', { alias: 'Pru', monto: 50 })).j.saldo, 100);
    sp.parar();
    let err = null; try { crearServidor({ modoPrecios: 'manual', ahora: () => T, log: () => {}, archivo: ap, adminKey: 'x', nBots: 0, dinero: 'real', cadena }); } catch (e) { err = e.message; }
    eq('M6 con DINERO=real sobre el archivo de la prueba, el servidor se niega a arrancar', /archivo nuevo/.test(err || ''), true);
  }
  // ── (supervisores) cuentas: contraseña temporal del panel, cambio de contraseña, suspendido sin retiros, depósito a la billetera anterior ──
  {
    s = crearServidor({ modoPrecios: 'manual', ahora: () => T, log: () => {}, archivo, adminKey: 'clave-test', nBots: 0, dinero: 'real', cadena, apiKeyAnalizador: '' });
    port = await s.iniciar(0); empujar();
    const tmp = (await A('clave', { alias: 'Beto' })).j;
    eq('K1 el panel da una contraseña temporal y cierra la sesión de Beto', tmp.ok && tmp.temporal.length === 12 && (await P('cajero', {}, tk.Beto)).status === 401, true);
    eq('K1b tras la contraseña temporal, los retiros esperan 48 h', s.S.usuarios[Object.keys(s.S.usuarios).find(k => s.S.usuarios[k].alias === 'Beto')].retirosDesde > T + 47 * 3600e3, true);
    { const tb0 = (await P('entrar', { email: 'beto@x.co', clave: tmp.temporal })).j.token; await P('identidad', { nombre: 'Beto Gómez', tipoDoc: 'CI', documento: '7654321', pais: 'VE' }, tb0); await P('billetera', { direccion: '0x' + 'c3'.repeat(20) }, tb0);
      eq('K1c el aviso dice que se restableció la contraseña (no que cambió la billetera)', /^Se restableció tu contraseña/.test((await P('retiro', { monto: 1 }, tb0)).j.error || ''), true); }
    for (let i = 0; i < 55; i++) await pedir(port, '/api/entrar', { email: 'caro@x.co', clave: 'mala-' + i }, { 'cf-connecting-ip': '10.9.' + Math.floor(i / 5) + '.' + i });
    eq('K1d 50 fallos repartidos entre muchas conexiones frenan al que adivina', (await pedir(port, '/api/entrar', { email: 'caro@x.co', clave: 'mala-x' }, { 'cf-connecting-ip': '10.99.0.1' })).status, 429);
    const tb = (await P('entrar', { email: 'beto@x.co', clave: tmp.temporal })).j.token;
    eq('K2 entra con la temporal', !!tb, true);
    eq('K3 cambiar pide la actual', (await P('clave', { actual: 'otra-cosa-1', clave: 'nueva-clave-Beto' }, tb)).j.error, 'La contraseña actual no es correcta');
    eq('K4 la cambia', (await P('clave', { actual: tmp.temporal, clave: 'nueva-clave-Beto' }, tb)).j.ok, true);
    eq('K5 entra con la nueva', (await P('entrar', { email: 'beto@x.co', clave: 'nueva-clave-Beto' })).status, 200);
    tk.Beto = (await P('entrar', { email: 'beto@x.co', clave: 'nueva-clave-Beto' })).j.token;
    await A('suspender', { alias: 'Ana', suspendido: true });
    eq('K6 una cuenta suspendida no pide retiros', (await P('retiro', { monto: 1 }, tk.Ana)).j.error, 'Tu cuenta está suspendida: escribe a soporte');
    await A('suspender', { alias: 'Ana', suspendido: false });
    const dv = (await P('deposito/pedir', { monto: 3 }, tk.Ana)).j;
    const NUEVA = '0x' + 'ef'.repeat(20);
    eq('K7 Rafael cambia la billetera de depósitos', (await A('billetera', { direccion: NUEVA })).j.direccion, NUEVA);
    txs[H(8)] = tx([{ token: USDT, de: '0x08' + '0'.repeat(38), a: DEST, micro: m6(dv.deposito.monto) }]);
    eq('K8 lo que Ana envió a la billetera anterior (la que se le dio) se acredita igual', (await P('deposito/confirmar', { txhash: H(8) }, tk.Ana)).j.monto, dv.deposito.monto);
    eq('K9 el depósito nuevo ya da la dirección nueva', (await P('deposito/pedir', { monto: 3 }, tk.Ana)).j.direccion, NUEVA);
    const rk = await pedir(port, '/api/ranking');
    eq('K10 el ranking público no muestra dinero', Array.isArray(rk.j) && rk.j.every(x => !('neto' in x)), true);
    eq('K11 el libro sigue cuadrando', (await A('resumen')).j.cuadre.cuadra, true);
    s.parar();
  }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  console.log('cajero: ' + ok + ' bien, ' + mal + ' mal');
  process.exit(mal ? 1 : 0);
})().catch(e => { console.log('ERROR', e); process.exit(1); });
