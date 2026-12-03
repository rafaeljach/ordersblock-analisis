"""v139 · /grafico-plan (sin red): el droplet dibuja el plan EXACTAMENTE como la simulacion a ciegas con que se midio la IA
revisora (pixel a pixel), exige la clave, valida la entrada y, si no puede dibujar igual, responde 503 en vez de dibujar distinto."""
import base64, hashlib, importlib, io, json, os, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ["ORDERSBLOCK_DB"] = os.path.join(tempfile.mkdtemp(), "t.db")
os.environ["ORDERSBLOCK_LIMITE_MINUTO"] = "50"
CLAVE = "clave_grafico_" + "x" * 20
os.environ["ORDERSBLOCK_API_KEY"] = CLAVE
from starlette.testclient import TestClient

ok = True
def chk(nombre, cond, extra=""):
    global ok
    ok = ok and bool(cond)
    print(("OK    " if cond else "FALLA ") + nombre + (("  " + str(extra)) if extra else ""))

import api
api = importlib.reload(api)
import grafico
REF = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "datos", "caso_grafico_A001.json")))
H = {"X-API-Key": CLAVE, "Content-Type": "application/json"}

try:
    import matplotlib
    version = matplotlib.__version__
except ImportError:
    version = None

with TestClient(api.app) as c:
    chk("1. Sin clave: 401", c.post("/grafico-plan", content=json.dumps(REF["plan"])).status_code == 401)
    chk("2. Clave mala: 401", c.post("/grafico-plan", content=json.dumps(REF["plan"]), headers={"X-API-Key": "mala"}).status_code == 401)
    chk("3. GET no existe (solo POST)", c.get("/grafico-plan", headers=H).status_code == 405)
    chk("4. Cuerpo que no es JSON: 400", c.post("/grafico-plan", content=b"{no", headers=H).status_code == 400)
    chk("5. Cuerpo enorme: 413", c.post("/grafico-plan", content=b"[" + b"1," * 70000 + b"1]", headers=H).status_code == 413)
    chk("5b. JSON anidado a lo bestia: 400, no 500", c.post("/grafico-plan", content=b"[" * 50000 + b"]" * 50000, headers=H).status_code in (400, 413))
    malos = []
    for cambio in ({"dir": 2}, {"tf": 5}, {"modo": "x"}, {"e1": -1}, {"sl": "nan"}, {"caso": "a b<"}, {"h4": [[1, 2, 0.5, 1.5]] * 5},
                   {"h1": [[1, 0.9, 1.2, 1]] * 30}, {"m15": [[1, 2, 0.5]] * 30}, {"m15": [[1, 2, 0.5, 1.5]] * 201}):
        d = dict(REF["plan"]); d.update(cambio)
        r = c.post("/grafico-plan", content=json.dumps(d), headers=H)
        if r.status_code != 400 or r.json().get("ok") is not False: malos.append((cambio if len(str(cambio)) < 40 else list(cambio)[0], r.status_code))
    chk("6. Datos invalidos (direccion, temporalidad, modo, precios, caso, velas cortas, incoherentes, sin cierre o de mas): 400", not malos, malos)

    if version == grafico.MATPLOTLIB:
        r = c.post("/grafico-plan", content=json.dumps(REF["plan"]), headers=H)
        j = r.json() if r.status_code == 200 else {}
        png = base64.b64decode(j.get("datos", {}).get("png_b64", "")) if j.get("ok") else b""
        chk("7. Dibuja: 200 con un PNG y la version del dibujo", r.status_code == 200 and png[:8] == b"\x89PNG\r\n\x1a\n" and j["datos"]["motor"].startswith("matplotlib " + grafico.MATPLOTLIB), r.status_code)
        from PIL import Image
        px = Image.open(io.BytesIO(png)).convert("RGB")
        huella = hashlib.sha256(px.tobytes()).hexdigest()
        chk("8. El grafico es pixel a pixel el que vio la IA en la simulacion (caso A001)", huella == REF["pixeles_sha256"] and px.size == (REF["ancho"], REF["alto"]), huella[:16])
        d = dict(REF["plan"]); d["caso"] = "999"
        r2 = c.post("/grafico-plan", content=json.dumps(d), headers=H)
        chk("9. Otro numero de caso cambia solo el titulo (el dibujo es determinista)", r2.status_code == 200 and r2.json()["datos"]["png_b64"] != j["datos"]["png_b64"])
        # sin la fuente de la simulacion no se dibuja (se prueba en una copia del modulo)
        g2 = importlib.reload(grafico); g2.MD5_FUENTE = "0" * 32
        try:
            g2.grafico_plan(REF["plan"]); sin = False
        except g2.DibujoNoDisponible:
            sin = True
        chk("10. Con otra fuente no dibuja (DibujoNoDisponible)", sin)
        importlib.reload(grafico)
    else:
        r = c.post("/grafico-plan", content=json.dumps(REF["plan"]), headers=H)
        chk("7. Sin matplotlib " + grafico.MATPLOTLIB + " (aqui: " + str(version) + "): responde 503 y no dibuja distinto",
            r.status_code == 503 and grafico.MATPLOTLIB in r.json().get("error", ""), r.status_code)
        # el despliegue NO debe pasar con el dibujo muerto: sin el, el analizador queda en ESPERAR para todos
        chk("8. Este servidor no puede dibujar como la simulacion (hace falta Python 3.11 o mas con matplotlib " + grafico.MATPLOTLIB + "): no se despliega", False)

print("\nTODO OK" if ok else "\nHAY FALLAS"); sys.exit(0 if ok else 1)
