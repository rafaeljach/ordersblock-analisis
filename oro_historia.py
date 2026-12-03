"""v139 · Historia del oro (perpetuo XAUUSDT de Bybit) para el Worker de OrdersBlock.

Bybit bloquea por pais a muchos centros de datos de Cloudflare (donde suele correr el cron del Worker); el droplet si llega.
Se pide hacia atras de 1000 en 1000 velas (end = la mas vieja - 1). Si una pagina falla, falla todo: nunca una historia a
medias. Las velas fuera del horario del oro las quita el Worker (mismo filtro que en la simulacion)."""
import threading
import time

import requests

URL = "https://api.bybit.com/v5/market/kline"
INTERVALOS = {"15": 15, "60": 60}
_cache = {}
_cerrojo = threading.Lock()


class ErrorHistoria(RuntimeError):
    pass


def historia(tf: str, paginas: int, get=requests.get, ahora=None) -> dict:
    if tf not in INTERVALOS:
        raise ValueError("tf debe ser 15 o 60")
    paginas = max(1, min(4, int(paginas)))
    clave = (tf, paginas)
    t = ahora if ahora is not None else time.time()
    with _cerrojo:
        hit = _cache.get(clave)
        if hit and t - hit[0] < 60:
            return hit[1]
    paso = INTERVALOS[tf] * 60000
    fin, todas = None, {}
    for _ in range(paginas):
        params = {"category": "linear", "symbol": "XAUUSDT", "interval": tf, "limit": 1000}
        if fin is not None:
            params["end"] = fin
        try:
            r = get(URL, params=params, timeout=12)
        except Exception as e:  # noqa: BLE001
            raise ErrorHistoria(f"Bybit sin conexion ({type(e).__name__})")
        if getattr(r, "status_code", 0) != 200:
            raise ErrorHistoria(f"Bybit respondio HTTP {getattr(r, 'status_code', '?')}")
        try:
            d = r.json()
        except ValueError:
            raise ErrorHistoria("Bybit no devolvio JSON")
        if not isinstance(d, dict) or d.get("retCode") != 0:
            raise ErrorHistoria(f"Bybit retCode {d.get('retCode') if isinstance(d, dict) else '?'}")
        lista = (d.get("result") or {}).get("list") or []
        if not isinstance(lista, list) or not lista:
            break
        nuevas = []
        for f in lista:
            try:
                ts, o, h, l, c = int(f[0]), float(f[1]), float(f[2]), float(f[3]), float(f[4])
            except (TypeError, ValueError, IndexError):
                continue
            if ts % paso or min(o, h, l, c) <= 0 or h < max(o, c, l) or l > min(o, c, h):
                continue
            nuevas.append((ts, o, h, l, c))
        if not nuevas:
            break
        for v in nuevas:
            todas[v[0]] = v
        fin = min(v[0] for v in nuevas) - 1
        if len(lista) < 1000:
            break
    velas = [list(todas[k]) for k in sorted(todas)]
    if not velas:
        raise ErrorHistoria("Bybit no devolvio velas de XAUUSDT")
    out = {"fuente": "bybit:XAUUSDT", "tf": int(tf), "velas": velas}
    with _cerrojo:
        _cache[clave] = (t, out)
    return out
