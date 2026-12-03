"""Grafico del plan para la IA revisora de OrdersBlock (v139).

Dibuja EXACTAMENTE como la simulacion a ciegas con que se midio la revision (63 de 68 planes con confianza ALTA en TP1):
tres paneles (4H, 1H, 15M) con las velas hasta la hora del plan, la zona de entrada, el SL y el TP1, y el precio
reescalado (entrada 1 = 1000) para que la IA no sepa que mercado ni que precio mira. Cualquier cambio de este dibujo
invalida esa medicion: no se toca sin volver a simular.

Entrada (JSON del Worker): caso, dir (1 compra / -1 venta), tf (minutos), modo ('conf' o 'toque'), e1, e3, sl, tp1,
h4, h1, m15 (listas de [o, h, l, c], de la mas antigua a la mas reciente).
"""
import base64
import hashlib
import io
import math
import os
import threading

MAX_VELAS = {"h4": 200, "h1": 200, "m15": 200}


class ErrorGrafico(ValueError):
    pass


class DibujoNoDisponible(RuntimeError):
    """El droplet no puede dibujar igual que la simulacion (otra version de matplotlib o sin la fuente): no se dibuja."""


# La simulacion se dibujo con la fuente Inter 4.0 y sin "hinting". Va dentro del repositorio (licencia SIL OFL 1.1, ver
# fuentes/LICENCIA_Inter_OFL.txt) para que el droplet dibuje igual. Sin ella no se dibuja: otro dibujo no tiene medicion.
FUENTE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fuentes", "Inter-Regular.otf")
MD5_FUENTE = "fb463c033669a8e49b66504491bf385f"
MATPLOTLIB = "3.11.2"   # la version con que se dibujo la simulacion (pide Python 3.11 o mas); otra version dibuja distinto
ESTILO = {"font.family": ["Inter", "sans-serif", "DejaVu Sans"], "text.hinting": "no_hinting"}
_lista = {"ok": False}
_cerrojo = threading.Lock()


def _preparar():
    with _cerrojo:
        if _lista["ok"]:
            return
        os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib-ordersblock")
        try:
            with open(FUENTE, "rb") as f:
                md5 = hashlib.md5(f.read()).hexdigest()
        except OSError:
            raise DibujoNoDisponible("falta la fuente " + FUENTE)
        if md5 != MD5_FUENTE:
            raise DibujoNoDisponible("la fuente Inter no es la de la simulacion (md5 " + md5 + ")")
        try:
            import matplotlib
        except ImportError:
            raise DibujoNoDisponible("matplotlib no esta instalado (hace falta la " + MATPLOTLIB + ", con Python 3.11 o mas)")
        if matplotlib.__version__ != MATPLOTLIB:
            raise DibujoNoDisponible("matplotlib " + matplotlib.__version__ + " dibuja distinto que la simulacion (hace falta la " + MATPLOTLIB + ", con Python 3.11 o mas)")
        matplotlib.use("Agg")
        from matplotlib import font_manager
        font_manager.fontManager.addfont(FUENTE)
        if not font_manager.findfont(font_manager.FontProperties(family="Inter"), fallback_to_default=False).endswith("Inter-Regular.otf"):
            raise DibujoNoDisponible("matplotlib no encuentra la fuente Inter")
        _lista["ok"] = True


def _num(v, nombre):
    try:
        x = float(v)
    except (TypeError, ValueError):
        raise ErrorGrafico(f"{nombre} no es un numero")
    if not math.isfinite(x) or x <= 0:
        raise ErrorGrafico(f"{nombre} debe ser un numero positivo")
    return x


def validar(d):
    if not isinstance(d, dict):
        raise ErrorGrafico("el cuerpo debe ser un objeto JSON")
    caso = str(d.get("caso", ""))[:24]
    if not caso.replace("-", "").replace("_", "").isalnum():
        raise ErrorGrafico("caso invalido")
    try:
        dr = int(d.get("dir"))
        tf = int(d.get("tf"))
    except (TypeError, ValueError):
        raise ErrorGrafico("dir y tf deben ser enteros")
    if dr not in (1, -1):
        raise ErrorGrafico("dir debe ser 1 o -1")
    if tf not in (15, 30, 60, 240):
        raise ErrorGrafico("tf debe ser 15, 30, 60 o 240")
    modo = d.get("modo")
    if modo not in ("conf", "toque"):
        raise ErrorGrafico("modo debe ser conf o toque")
    p = {k: _num(d.get(k), k) for k in ("e1", "e3", "sl", "tp1")}
    velas = {}
    for k, tope in MAX_VELAS.items():
        v = d.get(k)
        if not isinstance(v, list) or not (20 <= len(v) <= tope):
            raise ErrorGrafico(f"{k} debe traer de 20 a {tope} velas")
        fila = []
        for i, x in enumerate(v):
            if not isinstance(x, (list, tuple)) or len(x) != 4:
                raise ErrorGrafico(f"{k}[{i}] debe ser [o, h, l, c]")
            o, h, l, c = (_num(y, f"{k}[{i}]") for y in x)
            if h < max(o, c, l) or l > min(o, c, h):
                raise ErrorGrafico(f"{k}[{i}] tiene maximo o minimo incoherente")
            fila.append({"o": o, "h": h, "l": l, "c": c})
        velas[k] = fila
    return dict(id=caso, dir=dr, tf=tf, modo=modo, **p, **velas)


def dibujar(c):
    """c = plan validado. Devuelve los bytes del PNG. Mismo codigo de dibujo que la simulacion."""
    _preparar()
    import matplotlib
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    with _cerrojo, matplotlib.rc_context(ESTILO):
        return _dibujar(c, plt, Rectangle)


def _dibujar(c, plt, Rectangle):
    ref = c["e1"]

    def k(p):
        return p / ref * 1000

    fig, axs = plt.subplots(3, 1, figsize=(11, 11), dpi=90)
    try:
        for ax, (nom, v) in zip(axs, (("4H", c["h4"]), ("1H", c["h1"]), ("15M", c["m15"]))):
            for i, x in enumerate(v):
                o, h, l, cl = k(x["o"]), k(x["h"]), k(x["l"]), k(x["c"])
                col = "#1a9850" if cl >= o else "#d73027"
                ax.plot([i, i], [l, h], color=col, lw=0.8)
                ax.add_patch(Rectangle((i - 0.35, min(o, cl)), 0.7, max(abs(cl - o), 1e-6), color=col))
            n = len(v)
            lo, hi = sorted((k(c["e1"]), k(c["e3"])))
            ax.axhspan(lo, hi, color="#fdae61", alpha=0.35)
            ax.axhline(k(c["sl"]), color="#b2182b", lw=1.2, ls="--")
            ax.axhline(k(c["tp1"]), color="#1a9850", lw=1.2, ls="--")
            ax.text(n + 0.5, k(c["sl"]), " SL", color="#b2182b", va="center", fontsize=9)
            ax.text(n + 0.5, k(c["tp1"]), " TP1", color="#1a9850", va="center", fontsize=9)
            ax.text(n + 0.5, (lo + hi) / 2, " ZONA", color="#d95f02", va="center", fontsize=9)
            ax.set_xlim(-1, n + 6)
            ax.set_title(nom + " (la ultima vela es la mas reciente; no hay velas futuras)", fontsize=10, loc="left")
            ax.set_xticks([])
            ax.grid(alpha=0.2)
            ys = [k(x["l"]) for x in v] + [k(x["h"]) for x in v] + [k(c["sl"]), k(c["tp1"]), lo, hi]
            pad = (max(ys) - min(ys)) * 0.04
            ax.set_ylim(min(ys) - pad, max(ys) + pad)
        fig.suptitle("Caso %s · plan %s en %sM · entrada %s · precio reescalado (entrada 1 = 1000)" % (
            c["id"], "VENTA" if c["dir"] == -1 else "COMPRA", c["tf"],
            "con confirmacion de 15M" if c["modo"] == "conf" else "al tocar la zona"), fontsize=11)
        fig.tight_layout()
        buf = io.BytesIO()
        fig.savefig(buf, format="png")
        return buf.getvalue()
    finally:
        plt.close(fig)


def grafico_plan(datos):
    """Valida, dibuja y devuelve {'png_b64', 'bytes'}."""
    png = dibujar(validar(datos))
    return {"png_b64": base64.b64encode(png).decode("ascii"), "bytes": len(png), "motor": "matplotlib " + MATPLOTLIB + " · Inter " + MD5_FUENTE[:8]}
