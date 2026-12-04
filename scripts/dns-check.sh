#!/usr/bin/env bash
# Проверка DNS scanrecipe.ru — до/после подключения Яндекс 360 (почта support@scanrecipe.ru)
# Запуск: bash scripts/dns-check.sh
DOMAIN="scanrecipe.ru"

if command -v dig >/dev/null 2>&1; then
  q() {
    local out
    out="$(dig +short "$2" "$1" 2>/dev/null | grep -v '^;' | sed 's/"//g')"
    if [ -n "$out" ]; then printf '%s\n' "$out"; else echo "(пусто)"; fi
  }
else
  # fallback: DNS-over-HTTPS через Google
  q() {
    curl -s "https://dns.google/resolve?name=$1&type=$2" | python3 -c '
import sys, json
d = json.load(sys.stdin)
ans = [a.get("data","").strip().strip("\"") for a in d.get("Answer", [])]
print("\n".join(ans) if ans else "(пусто)")
'
  }
fi

echo "=== scanrecipe.ru: NS"
q "$DOMAIN" NS
echo "=== scanrecipe.ru: A (сайт, GitHub Pages)"
q "$DOMAIN" A
echo "=== www.scanrecipe.ru: CNAME"
q "www.$DOMAIN" CNAME
echo "=== www.scanrecipe.ru: A"
q "www.$DOMAIN" A
echo "=== api.scanrecipe.ru: A/CNAME (Vercel)"
q "api.$DOMAIN" A
echo "=== scanrecipe.ru: MX (до настройки должно быть пусто; после — mx.yandex.net)"
q "$DOMAIN" MX
echo "=== scanrecipe.ru: TXT (SPF / подтверждения владения)"
q "$DOMAIN" TXT
echo "=== _dmarc.scanrecipe.ru: TXT"
q "_dmarc.$DOMAIN" TXT
echo "=== mail._domainkey.scanrecipe.ru: TXT (DKIM — появится после подключения Яндекса)"
q "mail._domainkey.$DOMAIN" TXT
