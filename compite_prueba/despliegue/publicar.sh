#!/usr/bin/env bash
# Publica la prueba en https://compite.ordersblock.com sin dañar lo que ya funciona.
# - Copia de seguridad de la configuración antes de tocarla.
# - Valida antes de reiniciar.
# - Comprueba que analisis.ordersblock.com responde igual que antes; si no, deshace todo solo.
# Uso (como root): bash despliegue/publicar.sh
set -euo pipefail
HOST=compite.ordersblock.com
PUERTO=8095
CFG=/etc/cloudflared/config.yml
[ "$(id -u)" = 0 ] || { echo "Ejecuta como root"; exit 1; }
curl -fsS "http://127.0.0.1:$PUERTO/api/salud" >/dev/null || { echo "Primero instala la prueba (instalar.sh): el puerto $PUERTO no responde."; exit 1; }

codigo() { local c; c=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$1" || true); echo "${c:-000}"; }
# Espera hasta 45 s a que el analizador vuelva a responder como antes (el túnel tarda en reconectar).
esperar_igual() { local i c; for i in $(seq 1 9); do sleep 5; c=$(codigo https://analisis.ordersblock.com/salud); [ "$c" = "$ANTES" ] && { echo "$c"; return 0; }; done; echo "$c"; return 1; }
ANTES=$(codigo https://analisis.ordersblock.com/salud)
echo "analisis.ordersblock.com antes: $ANTES"
[ "$ANTES" = 200 ] || { echo "El analizador no responde bien ahora ($ANTES). No toco el túnel; inténtalo cuando esté normal."; exit 1; }

if [ -f "$CFG" ] && grep -q '^ingress:' "$CFG"; then
  echo "Encontré un túnel de Cloudflare con archivo de configuración ($CFG)."
  if grep -q "hostname: $HOST" "$CFG"; then echo "$HOST ya estaba en el túnel."; else
    COPIA="$CFG.antes-compite.$(date +%Y%m%d%H%M%S)"
    cp -a "$CFG" "$COPIA"; echo "Copia de seguridad: $COPIA"
    # Inserta la regla antes de la regla final (la que no tiene hostname, p. ej. http_status:404)
    python3 - "$CFG" "$HOST" "$PUERTO" <<'PY'
import sys, re
ruta, host, puerto = sys.argv[1], sys.argv[2], sys.argv[3]
lineas = open(ruta).read().split('\n')
i_final = None
for i, l in enumerate(lineas):
    if re.match(r'^\s*-\s*service:\s*http_status:', l): i_final = i
if i_final is None: sys.exit('No encontré la regla final http_status en el ingress; no toco nada.')
sangria = re.match(r'^(\s*)-', lineas[i_final]).group(1)
nuevo = [sangria + '- hostname: ' + host, sangria + '  service: http://127.0.0.1:' + puerto]
open(ruta, 'w').write('\n'.join(lineas[:i_final] + nuevo + lineas[i_final:]))
PY
    if ! cloudflared tunnel --config "$CFG" ingress validate; then
      cp -a "$COPIA" "$CFG"; echo "La configuración nueva no valida. Dejé todo como estaba."; exit 1
    fi
    TUNEL=$(awk '/^tunnel:/{print $2}' "$CFG")
    cloudflared tunnel route dns "$TUNEL" "$HOST" || echo "Aviso: no pude crear el registro DNS; créalo en Cloudflare (CNAME $HOST → $TUNEL.cfargotunnel.com, con proxy)."
    echo "Reinicio el túnel: el analizador se corta unos segundos mientras reconecta."
    systemctl restart cloudflared
    if DESPUES=$(esperar_igual); then echo "analisis.ordersblock.com después: $DESPUES"; else
      echo "El analizador cambió de respuesta. Deshago el cambio."
      echo "analisis.ordersblock.com respondió $DESPUES en vez de $ANTES."
      cp -a "$COPIA" "$CFG"; systemctl restart cloudflared
      echo "Restaurado. analisis.ordersblock.com: $(esperar_igual)"; exit 1
    fi
  fi
elif systemctl is-active --quiet cloudflared; then
  echo "El túnel se administra desde el panel de Cloudflare (no hay $CFG). No toco nada aquí."
  echo "Hazlo desde el celular: Cloudflare → Zero Trust → Networks → Tunnels → tu túnel → Public hostname → Add:"
  echo "  Subdomain: compite · Domain: ordersblock.com · Type: HTTP · URL: localhost:$PUERTO"
  exit 0
else
  echo "No encontré cloudflared activo. No toco nada: avisa a Claude cómo está publicado analisis.ordersblock.com."
  exit 1
fi
sleep 5
echo "Prueba publicada: https://$HOST → $(codigo https://$HOST/api/salud)"
