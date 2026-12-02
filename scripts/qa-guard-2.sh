#!/usr/bin/env bash
# QA-2 этапа 1.2: блокировка входа после 8 неверных паролей (БД) + админ-guard (БД).
set -uo pipefail
BASE="${1:-https://api.scanrecipe.ru}"
EMAIL="qa-lock@scanrecipe.ru"
PASS="QaLock2026"

echo "=== 1. Регистрация тестового аккаунта $EMAIL ==="
curl -s --max-time 20 -o /tmp/qa_reg.json -w 'HTTP %{http_code}\n' -X POST "$BASE/api/auth" \
  -H 'Content-Type: application/json' \
  -d "{\"action\":\"register\",\"email\":\"$EMAIL\",\"password\":\"$PASS\"}"
python3 -c "import json;d=json.load(open('/tmp/qa_reg.json'));print('trial:',d.get('quota',{}).get('plan'),d.get('error',''))" 2>/dev/null

echo
echo "=== 2. Ждём 320 с (очистка in-memory окна) ==="
sleep 320

echo "=== 3. 9 неверных паролей подряд ==="
for i in $(seq 1 9); do
  code=$(curl -s --max-time 20 -o /tmp/qa_auth.json -w '%{http_code}' -X POST "$BASE/api/auth" \
    -H 'Content-Type: application/json' \
    -d "{\"action\":\"login\",\"email\":\"$EMAIL\",\"password\":\"wrongpass$i\"}")
  err=$(python3 -c "import json;print(json.load(open('/tmp/qa_auth.json')).get('error'))" 2>/dev/null)
  echo "неверный пароль $i: HTTP $code, $err"
done

echo
echo "=== 4. 10-я попытка (неверный) — ожидаем 429 account_locked ==="
code=$(curl -s --max-time 20 -o /tmp/qa_auth.json -w '%{http_code}' -X POST "$BASE/api/auth" \
  -H 'Content-Type: application/json' \
  -d "{\"action\":\"login\",\"email\":\"$EMAIL\",\"password\":\"wrongpass10\"}")
err=$(python3 -c "import json;d=json.load(open('/tmp/qa_auth.json'));print(d.get('error'), '|', d.get('detail',''))" 2>/dev/null)
echo "HTTP $code, $err"

echo
echo "=== 5. ВЕРНЫЙ пароль при блокировке — тоже должен дать 429 account_locked ==="
code=$(curl -s --max-time 20 -o /tmp/qa_auth.json -w '%{http_code}' -X POST "$BASE/api/auth" \
  -H 'Content-Type: application/json' \
  -d "{\"action\":\"login\",\"email\":\"$EMAIL\",\"password\":\"$PASS\"}")
err=$(python3 -c "import json;d=json.load(open('/tmp/qa_auth.json'));print(d.get('error'))" 2>/dev/null)
echo "HTTP $code, $err"

echo
echo "=== 6. Админ-guard: 6 неверных паролей — 6-я должна дать 429 ==="
for i in $(seq 1 6); do
  code=$(curl -s --max-time 20 -o /tmp/qa_admin.json -w '%{http_code}' -X POST "$BASE/api/admin" \
    -H 'Content-Type: application/json' -H 'x-admin-password: definitely-wrong-password' \
    -d '{"action":"list"}')
  err=$(python3 -c "import json;print(json.load(open('/tmp/qa_admin.json')).get('error'))" 2>/dev/null)
  echo "админ $i: HTTP $code, $err"
done
