#!/usr/bin/env bash
# QA этапа 1.2 «Защита ПРО» — живая проверка api.scanrecipe.ru после деплоя.
# Проверяет: гостевую квоту (3 скана + 429 anon_quota), всплеск на /api/auth,
# перебор пароля админы. Значений секретов не печатает.
set -uo pipefail
BASE="${1:-https://api.scanrecipe.ru}"

IMG="$(base64 -w0 "$(dirname "$0")/../public/dishes/beef-goulash.jpg")"
BODY="{\"image\":\"data:image/jpeg;base64,${IMG}\"}"

scan() { curl -s --max-time 60 -o /tmp/qa_scan.json -w '%{http_code}' -X POST "$BASE/api/scan" -H 'Content-Type: application/json' -d "$BODY"; }

echo "=== Гостевая квота: 3 скана + 4-й должен дать 429 anon_quota ==="
for i in 1 2 3 4; do
  code=$(scan)
  anon=$(python3 -c "import json;d=json.load(open('/tmp/qa_scan.json'));a=d.get('anon');print(f\"anon.left={a['left']}\" if a else f\"error={d.get('error')}\")" 2>/dev/null)
  echo "скан $i: HTTP $code, $anon"
done

echo
echo "=== Всплеск /api/auth: 10 попыток + 11-я должна дать 429 rate_limited ==="
for i in $(seq 1 11); do
  code=$(curl -s --max-time 20 -o /tmp/qa_auth.json -w '%{http_code}' -X POST "$BASE/api/auth" -H 'Content-Type: application/json' -d '{"action":"login","email":"qa-burst@example.com","password":"wrongpass1"}')
  err=$(python3 -c "import json;print(json.load(open('/tmp/qa_auth.json')).get('error'))" 2>/dev/null)
  echo "попытка $i: HTTP $code, error=$err"
done

echo
echo "=== Перебор пароля админа: 5 неверных + 6-я должна дать 429 ==="
for i in $(seq 1 6); do
  code=$(curl -s --max-time 20 -o /tmp/qa_admin.json -w '%{http_code}' -X POST "$BASE/api/admin" -H 'Content-Type: application/json' -H 'x-admin-password: definitely-wrong-password' -d '{"action":"list"}')
  err=$(python3 -c "import json;print(json.load(open('/tmp/qa_admin.json')).get('error'))" 2>/dev/null)
  echo "попытка $i: HTTP $code, error=$err"
done
