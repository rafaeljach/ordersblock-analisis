"""v139 · /historia-oro (sin red): pagina hacia atras, no repite velas, descarta velas rotas, falla entera si una pagina falla,
exige la clave y valida tf y paginas."""
import importlib, json, os, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ["ORDERSBLOCK_DB"] = os.path.join(tempfile.mkdtemp(), "t.db")
os.environ["ORDERSBLOCK_LIMITE_MINUTO"] = "50"
CLAVE = "clave_oro_" + "x" * 24
os.environ["ORDERSBLOCK_API_KEY"] = CLAVE
from starlette.testclient import TestClient
import oro_historia

ok = True
def chk(nombre, cond, extra=""):
    global ok
    ok = ok and bool(cond)
    print(("OK    " if cond else "FALLA ") + nombre + (("  " + str(extra)) if extra else ""))

class R:
    def __init__(self, d, st=200): self.d, self.status_code = d, st
    def json(self): return self.d

T_FIN = 1796250600000   # una vela de 15M
def falso(fallar_en=None, codigo=200):
    llamadas = []
    def get(url, params=None, timeout=None):
        llamadas.append(dict(params))
        if fallar_en is not None and len(llamadas) == fallar_en:
            return R({"retCode": 10006, "retMsg": "rate"}, codigo)
        paso = int(params["interval"]) * 60000
        fin = params.get("end", T_FIN)
        ult = fin - fin % paso
        filas = []
        for k in range(1000):
            t = ult - k * paso
            filas.append([str(t), "4000", "4010", "3990", "4005", "1", "1"])
        filas[5] = ["x", "a"]                                    # basura: se descarta
        filas[6] = [filas[6][0], "4000", "3000", "3990", "4005"]   # maximo incoherente: se descarta
        return R({"retCode": 0, "result": {"list": filas}})
    return get, llamadas

g, ll = falso()
oro_historia._cache.clear()
h = oro_historia.historia("15", 3, get=g, ahora=0)
ts = [v[0] for v in h["velas"]]
chk("1. Tres paginas hacia atras con end = la vela mas vieja - 1", len(ll) == 3 and "end" not in ll[0] and ll[1]["end"] == min(int(x) for x in [T_FIN - k * 900000 for k in range(1000)]) - 1, ll[:2])
chk("2. En orden, sin repetidas, sin las velas rotas", ts == sorted(set(ts)) and len(ts) == 3 * 998 and h["fuente"] == "bybit:XAUUSDT", len(ts))
g2, ll2 = falso(fallar_en=2)
oro_historia._cache.clear()
try:
    oro_historia.historia("60", 3, get=g2, ahora=0); fallo = False
except oro_historia.ErrorHistoria:
    fallo = True
chk("3. Si una pagina falla, falla todo (nunca una historia a medias)", fallo)
g3, ll3 = falso(fallar_en=1, codigo=403)
oro_historia._cache.clear()
try:
    oro_historia.historia("15", 1, get=g3, ahora=0); m = ""
except oro_historia.ErrorHistoria as e:
    m = str(e)
chk("4. Bloqueo por pais (403): error claro", "403" in m, m)
g4, ll4 = falso()
oro_historia._cache.clear()
oro_historia.historia("15", 2, get=g4, ahora=100); oro_historia.historia("15", 2, get=g4, ahora=130)
chk("5. Cache de 60 s: la segunda peticion no vuelve a Bybit", len(ll4) == 2)

import api
api = importlib.reload(api)
H = {"X-API-Key": CLAVE}
with TestClient(api.app) as c:
    chk("6. Sin clave: 401", c.get("/historia-oro?tf=15&paginas=1").status_code == 401)
    chk("7. tf o paginas invalidos: 400", c.get("/historia-oro?tf=5&paginas=1", headers=H).status_code == 400 and c.get("/historia-oro?tf=15&paginas=9", headers=H).status_code == 400 and c.get("/historia-oro?tf=15&paginas=x", headers=H).status_code == 400)
    oro_historia._cache.clear()
    real = oro_historia.historia
    oro_historia.historia = lambda tf, p: real(tf, p, get=falso()[0], ahora=0)
    r = c.get("/historia-oro?tf=60&paginas=2", headers=H)
    chk("8. Con clave: 200 con las velas", r.status_code == 200 and len(r.json()["datos"]["velas"]) == 2 * 998, r.status_code)
    oro_historia.historia = lambda tf, p: real(tf, p, get=falso(fallar_en=1, codigo=403)[0], ahora=0)
    oro_historia._cache.clear()
    r = c.get("/historia-oro?tf=60&paginas=2", headers=H)
    chk("9. Bybit caido: 502 con el motivo", r.status_code == 502 and "403" in r.json()["error"], r.status_code)
    oro_historia.historia = real

print("\nTODO OK" if ok else "\nHAY FALLAS"); sys.exit(0 if ok else 1)
