#!/usr/bin/env bash
# saves the stripe keys into .env without showing them or leaving them in the history
# leave one empty to keep it. usage: bash scripts/claves-stripe.sh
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
# the site doesn't use these two (prices live in src/server/stripe/packs.ts), kept just in case
guardar STRIPE_PRICE_ID '^price_[A-Za-z0-9]+$' 'price_…, opcional'
guardar STRIPE_TOKENS_PRICE_ID '^price_[A-Za-z0-9]+$' 'price_…, opcional'
# STRIPE_ACCOUNT_RECOVERY_CODE is not asked on purpose: it gives access to the account, keep it in a password manager
