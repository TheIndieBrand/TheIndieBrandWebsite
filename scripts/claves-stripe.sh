#!/usr/bin/env bash
# Guarda en .env las claves de Stripe. No se ven al pegarlas ni quedan en el historial.
# Deja una vacía para no tocarla. Uso: bash scripts/claves-stripe.sh
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
touch .env
chmod 600 .env

guardar() {
    local nombre=$1 formato=$2 ayuda=$3 valor tmp
    read -rsp "$nombre ($ayuda): " valor
    echo
    valor=${valor//[[:space:]]/}
    valor=${valor#"$nombre="}
    if [[ -z $valor ]]; then
        echo "  sin cambios"
        return
    fi
    if [[ ! $valor =~ $formato ]]; then
        echo "  no tiene la forma esperada: no se guarda"
        return
    fi
    tmp=$(mktemp .env.XXXXXX)
    grep -v "^$nombre=" .env >"$tmp" || true
    if [[ -s $tmp && -n $(tail -c1 "$tmp") ]]; then echo >>"$tmp"; fi
    printf '%s=%s\n' "$nombre" "$valor" >>"$tmp"
    mv "$tmp" .env
    echo "  guardada"
}

guardar STRIPE_SECRET_KEY '^(sk|rk)_(test|live)_[A-Za-z0-9]+$' 'en local, la de prueba: sk_test_…'
guardar STRIPE_WEBHOOK_SECRET '^whsec_[A-Za-z0-9+/=]+$' 'whsec_…; en local puedes dejarla vacía'
# La web no usa estos dos (los precios están en server/stripe/packs.ts); se guardan por si hacen falta más adelante.
guardar STRIPE_PRICE_ID '^price_[A-Za-z0-9]+$' 'price_…, opcional'
guardar STRIPE_TOKENS_PRICE_ID '^price_[A-Za-z0-9]+$' 'price_…, opcional'
# STRIPE_ACCOUNT_RECOVERY_CODE no se pide a propósito: da acceso a la cuenta de Stripe y va en el gestor de contraseñas.
