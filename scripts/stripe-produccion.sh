#!/usr/bin/env bash
# Activa o apaga la compra de TBC en el servidor. Las claves no se ven al pegarlas ni quedan en el historial.
# Uso: sudo bash scripts/stripe-produccion.sh [--apagar]
# STRIPE_ENV_FILE cambia el archivo (para pruebas); en ese caso no reinicia nada.
set -euo pipefail
real=/etc/theindiebrand/web.env
archivo=${STRIPE_ENV_FILE:-$real}
umask 077

if [[ ! -w $archivo ]]; then
    echo "No puedo escribir en $archivo. Ejecútalo con sudo." >&2
    exit 1
fi

tmp=$(mktemp "$archivo.XXXXXX")
trap 'rm -f "$tmp"' EXIT
grep -vE '^STRIPE_(SECRET_KEY|WEBHOOK_SECRET)=' "$archivo" >"$tmp" || true
if [[ -s $tmp && -n $(tail -c1 "$tmp") ]]; then echo >>"$tmp"; fi

pedir() {
    local nombre=$1 formato=$2 ayuda=$3 valor
    read -rsp "$nombre ($ayuda): " valor
    echo
    valor=${valor//[[:space:]]/}
    valor=${valor#"$nombre="}
    if [[ ! $valor =~ $formato ]]; then
        echo "No tiene la forma esperada. No se ha cambiado nada." >&2
        exit 1
    fi
    printf '%s=%s\n' "$nombre" "$valor" >>"$tmp"
}

if [[ ${1:-} == --apagar ]]; then
    esperado=404
elif [[ -n ${1:-} ]]; then
    echo "Opción desconocida: $1" >&2
    exit 1
else
    esperado=400
    echo "Esto activa la compra con dinero real en theindiebrand.es."
    pedir STRIPE_SECRET_KEY '^sk_live_[A-Za-z0-9]+$' 'sk_live_…'
    pedir STRIPE_WEBHOOK_SECRET '^whsec_[A-Za-z0-9+/=]+$' 'whsec_… del webhook de esta web'
    read -rp "Escribe ACTIVAR para continuar: " confirmar
    if [[ $confirmar != ACTIVAR ]]; then
        echo "Cancelado. No se ha cambiado nada."
        exit 0
    fi
fi

chmod --reference="$archivo" "$tmp"
if [[ $EUID -eq 0 ]]; then chown --reference="$archivo" "$tmp"; fi
mv "$tmp" "$archivo"
echo "Guardado."
if [[ $archivo != "$real" ]]; then exit 0; fi

systemctl restart theindiebrand
sleep 3
puerto=$(sed -nE 's/^PORT=([0-9]+)$/\1/p' "$archivo")
codigo=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:${puerto:-3000}/api/stripe/webhook" || true)
if [[ $codigo == 404 ]]; then
    echo "La compra está apagada."
elif [[ $codigo == "$esperado" ]]; then
    echo "La compra está activa."
fi
if [[ $codigo != "$esperado" ]]; then
    echo "Respuesta inesperada ($codigo; se esperaba $esperado). Mira: journalctl -u theindiebrand -n 30" >&2
    exit 1
fi
