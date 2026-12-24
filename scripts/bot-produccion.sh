#!/usr/bin/env bash
# run it on your computer: asks for the discord bot token without showing it and saves it on the server by ssh
# usage: bash scripts/bot-produccion.sh [--apagar]
# BOT_ENV_FILE changes the file on the server (for tests), then the token isn't checked and nothing gets restarted
set -euo pipefail
servidor=${BOT_SSH:-cierzo}
archivo=${BOT_ENV_FILE:-/etc/theindiebrand/web.env}
if [[ -n ${1:-} && $1 != --apagar ]]; then
    echo "Opción desconocida: $1" >&2
    exit 1
fi

token=
if [[ ${1:-} != --apagar ]]; then
    read -rsp "Token del bot (no se verá al pegarlo): " token
    echo
    token=${token//[[:space:]]/}
    token=${token#DISCORD_BOT_TOKEN=}
    if [[ ! $token =~ ^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$ ]]; then
        echo "No tiene la forma de un token de bot. No se ha cambiado nada." >&2
        exit 1
    fi
    if [[ -z ${BOT_ENV_FILE:-} ]]; then
        # by stdin, so the token isn't in the process list
        codigo=$(printf 'header = "Authorization: Bot %s"\n' "$token" |
            curl -s -m 15 -o /dev/null -w '%{http_code}' -A 'DiscordBot (https://theindiebrand.es, 1.0)' -K - https://discord.com/api/v10/users/@me || true)
        if [[ $codigo != 200 ]]; then
            echo "Discord no acepta ese token (respuesta $codigo). No se ha cambiado nada." >&2
            exit 1
        fi
        echo "Discord acepta el token."
    fi
fi

# runs on the server as root. $1: file. the token comes by stdin, empty to remove it
remoto=$(
    cat <<'REMOTO'
set -euo pipefail
umask 077
archivo=$1
IFS= read -r token || true
if [[ ! -f $archivo ]]; then
    echo "No existe $archivo en el servidor. No se ha cambiado nada." >&2
    exit 1
fi
tmp=$(mktemp "$archivo.XXXXXX")
trap 'rm -f "$tmp"' EXIT
grep -v "^DISCORD_BOT_TOKEN=" "$archivo" >"$tmp" || true
if [[ -s $tmp && -n $(tail -c1 "$tmp") ]]; then echo >>"$tmp"; fi
if [[ -n $token ]]; then printf "DISCORD_BOT_TOKEN=%s\n" "$token" >>"$tmp"; fi
chmod --reference="$archivo" "$tmp"
chown --reference="$archivo" "$tmp"
mv "$tmp" "$archivo"
echo "Guardado en el servidor."
if [[ $archivo != /etc/theindiebrand/web.env ]]; then exit 0; fi
if [[ ! -f /srv/theindiebrand/src/server/bot.ts ]]; then
    echo "La web publicada todavía no tiene los avisos: empezarán al publicar la versión nueva."
    exit 0
fi
systemctl restart theindiebrand
sleep 3
if ! systemctl is-active --quiet theindiebrand; then
    echo "La web no ha arrancado. Mira en el servidor: journalctl -u theindiebrand -n 30" >&2
    exit 1
fi
if [[ -n $token ]]; then echo "Avisos por Discord activos."; else echo "Avisos por Discord apagados."; fi
REMOTO
)
printf '%s\n' "$token" | ssh -o ConnectTimeout=10 "$servidor" "sudo -n bash -c $(printf '%q' "$remoto") bash $(printf '%q' "$archivo")"
