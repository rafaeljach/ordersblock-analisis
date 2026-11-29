# Prueba en navegador: dos personas en celulares (390x844) juegan una partida.
import asyncio, os, subprocess, time, json, sys
from playwright.async_api import async_playwright
OUT = '/home/claude/compite_prueba/test/capturas'; os.makedirs(OUT, exist_ok=True)
fallas = []
def chk(n, c):
    print(('ok   ' if c else 'FALLA ') + n)
    if not c: fallas.append(n)

def lanzar(port, veloc, data):
    for f in os.listdir(os.path.dirname(data)):
        if f.startswith(os.path.basename(data)): os.remove(os.path.join(os.path.dirname(data), f))   # cada corrida empieza limpia
    env = dict(os.environ, PORT=str(port), VELOC=str(veloc), DATA=data, MIN='5')
    p = subprocess.Popen(['node', 'test/lanzar.js'], cwd='/home/claude/compite_prueba', env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    time.sleep(1.2); return p

async def registrar(ctx, url, alias, pais, errores):
    pg = await ctx.new_page()
    pg.on('console', lambda m: errores.append(alias + ': ' + m.text) if m.type == 'error' and 'WebSocket' not in m.text else None)
    pg.on('pageerror', lambda e: errores.append(alias + ' pageerror: ' + str(e)))
    async def resp(r):
        if r.status >= 400:
            try: print('   ', alias, r.status, r.url.split('/api/')[-1], await r.text())
            except Exception: pass
    pg.on('response', lambda r: asyncio.ensure_future(resp(r)))
    await pg.goto(url)
    await pg.fill('#alias', alias); await pg.select_option('#pais', pais); await pg.check('#mayor')
    await pg.fill('#rCorreo', alias.lower() + '@prueba.co'); await pg.fill('#rClave', 'clave-segura-' + alias)
    await pg.click('#fReg button[type=submit]')
    await pg.wait_for_selector('#vLobby:not(.hide)', timeout=5000)
    return pg

async def pixeles(pg):
    return await pg.evaluate("""() => { const c = document.getElementById('cv'); const g = c.getContext('2d'); const d = g.getImageData(0,0,c.width,c.height).data; let n=0; for (let i=0;i<d.length;i+=4) if (d[i+3]>0) n++; return n; }""")

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        # Fase A: tiempo real, gráfico y órdenes
        srv = lanzar(8199, 1, '/tmp/cyg_nav_a.json')
        try:
            errores = []
            url = 'http://127.0.0.1:8199/'
            c1 = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
            c2 = await b.new_context(viewport={'width': 390, 'height': 844})
            a = await registrar(c1, url, 'Rafa', 'CO', errores)
            z = await registrar(c2, url, 'Zoe', 'VE', errores)
            await a.screenshot(path=OUT + '/1_sala.png', full_page=True)
            chk('saldo inicial 50', '50.00 USD' in await a.inner_text('#saldo'))
            chk('línea fija visible', 'También puedes perder tu inscripción' in await a.inner_text('.fija'))
            await a.click('#bBuscar'); await z.click('#bBuscar')
            await a.wait_for_timeout(1500)
            chk('esperando rival', 'Buscando rival' in await a.inner_text('#cola'))
            await a.wait_for_selector('#vPartida:not(.hide)', timeout=25000)
            await z.wait_for_selector('#vPartida:not(.hide)', timeout=5000)
            await a.wait_for_timeout(2500)
            chk('gráfico dibujado', await pixeles(a) > 20000)
            chk('fuente de respaldo (aquí el exchange está bloqueado)', 'respaldo' in await a.inner_text('#fuente'))
            vals = []
            for _ in range(6):
                vals.append(await a.inner_text('#precio')); await a.wait_for_timeout(500)
            chk('precio se mueve (3 s)', len(set(vals)) >= 2)
            if len(set(vals)) < 2: print('   precio quieto', vals, await a.inner_text('#hdr'), await a.inner_text('#fuente'))
            chk('reloj corre', ':' in await a.inner_text('#reloj'))
            chk('marcador con 2', (await a.inner_text('#marcador')).count('%') == 2)
            await a.click('#pcts [data-p="100"]'); await a.click('#bCompra')
            await a.wait_for_timeout(1500)
            chk('orden abierta', 'Abierta a' in await a.inner_text('#estadoOrden'))
            chk('botón cerrar #1', await a.is_enabled('[data-cerrar="1"]'))
            chk('compra bloqueada por 5 min tras abrir', not await a.is_enabled('#bCompra'))
            lib = float((await a.inner_text('#libre')).split(':')[1].replace('USD','').strip())
            chk('con 100 % el libre es solo la ganancia abierta (< 50)', lib < 50)
            await a.click('#tfs [data-tf="5"]'); await a.wait_for_timeout(600)
            chk('cambia a 5m', await a.get_attribute('#tfs [data-tf="5"]', 'aria-pressed') == 'true')
            chk('línea de conexión', 'Conexión: Coinbase' in await a.inner_text('#diag'))
            chk('botón de sonido', 'Sonido: sí' in await a.inner_text('#bSonido'))
            await a.click('#bSonido'); chk('sonido se apaga', 'Sonido: no' in await a.inner_text('#bSonido')); await a.click('#bSonido')
            await a.click('#bAnalisis'); await a.wait_for_timeout(1200)
            txa = await a.inner_text('#analisis')
            chk('nuestro algoritmo da la dirección', 'LONG' in txa or 'SHORT' in txa or 'Sin dirección' in txa)
            if await a.locator('#bObjetivos').count():
                chk('objetivos ocultos al inicio', not await a.is_visible('#detObjetivos'))
                await a.click('#bObjetivos'); await a.wait_for_timeout(300)
                chk('botón Objetivos muestra entrada, stop y objetivo', await a.is_visible('#detObjetivos') and 'Stop' in await a.inner_text('#detObjetivos') and 'TP1' in await a.inner_text('#detObjetivos'))
            await a.screenshot(path=OUT + '/2_partida_movil.png', full_page=True)
            await z.click('#bVenta'); await z.wait_for_timeout(1200)
            await a.click('[data-cerrar="1"]'); await a.wait_for_timeout(1500)
            chk('confirma cierre', 'Cerrada a' in await a.inner_text('#estadoOrden'))
            await a.wait_for_timeout(2500)
            chk('historial 1 operación', (await a.inner_text('#nCerradas')).strip() == '1')
            chk('espera entre aperturas', 'Espera' in await a.inner_text('#estadoOrden'))
            await a.set_viewport_size({'width': 1280, 'height': 800}); await a.wait_for_timeout(800)
            await a.screenshot(path=OUT + '/3_partida_escritorio.png')
            # Panel de control
            ad = await c1.new_page(); ad.on('dialog', lambda dlg: asyncio.ensure_future(dlg.accept()))
            ad.on('pageerror', lambda e: errores.append('panel pageerror: ' + str(e)))
            await ad.goto(url + '#admin'); await ad.fill('#akey', 'mala'); await ad.click('#bAdm'); await ad.wait_for_timeout(700)
            chk('panel con clave mala no entra', 'Clave de administrador' in await ad.inner_text('#admEstado') and not await ad.is_visible('#admTodo'))
            await ad.fill('#akey', 'clave-nav'); await ad.click('#bAdm'); await ad.wait_for_selector('#admTodo:not(.hide)', timeout=5000)
            chk('panel: cuadre visible', 'Cuadra' in await ad.inner_text('#kpis'))
            chk('panel: personas', 'Rafa' in await ad.inner_text('#aUsuarios') and 'Zoe' in await ad.inner_text('#aUsuarios'))
            chk('panel: bots listados', 'bot_' in await ad.inner_text('#aBots'))
            await ad.wait_for_timeout(5500)
            filas = await ad.locator('#aVivas [data-anular]').count()
            chk('panel: partidas en curso (bots y personas)', filas >= 2)
            await ad.locator('#aVivas [data-anular]').first.click(); await ad.wait_for_timeout(1500)
            chk('panel: anular quita la partida', await ad.locator('#aVivas [data-anular]').count() < filas or 'Hecho' in await ad.inner_text('#admEstado'))
            await ad.click('[data-cfg="botsActivos"] [data-v="false"]'); await ad.wait_for_timeout(1200)
            chk('panel: apagar bots', await ad.get_attribute('[data-cfg="botsActivos"] [data-v="false"]', 'aria-pressed') == 'true')
            await ad.click('[data-cfg="botsActivos"] [data-v="true"]'); await ad.wait_for_timeout(800)
            async with ad.expect_download() as dl:
                await ad.click('#bCsvLibro')
            ruta = await (await dl.value).path(); contenido = open(ruta, encoding='utf-8-sig').read()
            chk('panel: CSV del libro', contenido.startswith('"N.º";"Fecha (Bogotá)"') and 'Saldo inicial de prueba' in contenido)
            await ad.set_viewport_size({'width': 390, 'height': 844}); await ad.wait_for_timeout(600)
            await ad.screenshot(path=OUT + '/6_panel_movil.png', full_page=True)
            ancho = await ad.evaluate('document.documentElement.scrollWidth')
            chk('panel: sin desborde horizontal a 390 px', ancho <= 392)
            chk('sin errores de página', not errores)
            if errores: print(errores[:5])
        finally:
            srv.terminate()
        # Fase B: reloj del servidor 40x para ver el final de la partida y la advertencia
        srv = lanzar(8198, 40, '/tmp/cyg_nav_b.json')
        try:
            errores = []
            url = 'http://127.0.0.1:8198/'
            c1 = await b.new_context(viewport={'width': 390, 'height': 844}); c2 = await b.new_context(viewport={'width': 390, 'height': 844})
            a = await registrar(c1, url, 'Rafa', 'CO', errores); z = await registrar(c2, url, 'Zoe', 'VE', errores)
            for ronda in range(3):
                await a.click('#bBuscar'); await z.click('#bBuscar')
                await a.wait_for_selector('#vPartida:not(.hide)', timeout=20000)
                await a.wait_for_timeout(800)
                await a.click('#bCompra') if ronda < 2 else None
                await a.wait_for_selector('#mRes:not(.hide)', timeout=20000)
                if ronda == 0:
                    await a.screenshot(path=OUT + '/4_resultado.png')
                    chk('modal de resultado', 'Recibes' in await a.inner_text('#resP'))
                await a.click('#bResOk')
                await z.wait_for_selector('#mRes:not(.hide)', timeout=5000); await z.click('#bResOk')
            st = await z.evaluate("fetch('/api/admin/resumen',{headers:{'x-admin-key':'clave-nav'}}).then(r=>r.json())")
            print('   casos:', [x['concepto'] for x in st['asientos'] if 'Resultado' in x['concepto'] or 'Anulada' in x['concepto']])
            # Zoe nunca operó: el algoritmo operó por ella o perdió; tras 3 pérdidas sale la advertencia
            await z.wait_for_timeout(1500)
            for nm, pg_ in (('Z', z), ('A', a)):
                print('  ', nm, await pg_.inner_text('#hdr'), '|', await pg_.inner_text('#hoy'), '|', await pg_.get_attribute('#mAdv', 'class'), '| vistas', await pg_.evaluate("[...document.querySelectorAll('main>section')].filter(e=>!e.classList.contains('hide')).map(e=>e.id).join()"), '| mRes', await pg_.get_attribute('#mRes','class'))
            vis_z = await z.is_visible('#mAdv'); vis_a = await a.is_visible('#mAdv')
            chk('advertencia a quien perdió 3', vis_z or vis_a)
            pg = z if vis_z else a
            await pg.screenshot(path=OUT + '/5_advertencia.png')
            chk('texto advertencia', 'Estás perdiendo.' in await pg.inner_text('#mAdv') and '¿Estás seguro de que deseas seguir?' in await pg.inner_text('#mAdv'))
            await pg.click('#bSeguir'); await pg.wait_for_timeout(1500)
            chk('advertencia se cierra', not await pg.is_visible('#mAdv'))
            await a.reload(); await a.wait_for_timeout(1500)
            chk('ranking con alias', 'Rafa' in await a.inner_text('#rank') and 'Zoe' in await a.inner_text('#rank'))
            chk('sin errores de página B', not errores)
            if errores: print(errores[:5])
        finally:
            srv.terminate()
        await b.close()
    print('navegador: ' + ('BIEN' if not fallas else 'MAL ' + str(fallas)))
    sys.exit(1 if fallas else 0)
asyncio.run(main())
