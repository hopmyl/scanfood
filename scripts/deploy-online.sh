#!/usr/bin/env bash
# Деплой зеркала СканРецепт с дизайном «Спокойный планировщик» на scanrecipe.online.
# Репозиторий: hopmyl/scanrecipe-online (GitHub Pages, ветка main, CNAME scanrecipe.online).
# Боевой scanrecipe.ru НЕ трогается: дизайн живёт в ветке online репозитория scanfood.
# Использование: bash scripts/deploy-online.sh "комментарий"
set -euo pipefail
cd "$(dirname "$0")/.."

MSG="${1:-deploy: $(date -u '+%Y-%m-%d %H:%M UTC')}"
TOKEN=$(git remote get-url origin | sed -E 's#https://([^@]+)@.*#\1#')
REMOTE="https://${TOKEN}@github.com/hopmyl/scanrecipe-online.git"

# Скан-API — тот же дефолт, что и у боевых зеркал (см. scripts/deploy-pages.sh)
export VITE_SCAN_API_URL="${SCAN_API_URL:-${VITE_SCAN_API_URL:-https://scanfood-lac.vercel.app}}"
export VITE_OPENROUTER_KEY="${OPENROUTER_KEY:-${VITE_OPENROUTER_KEY:-}}"
export VITE_OPENROUTER_MODEL="${OPENROUTER_MODEL:-${VITE_OPENROUTER_MODEL:-}}"

echo "[1/3] Сборка (base=/)..."
npm run build >/dev/null 2>&1
cp dist/index.html dist/404.html

# Зеркало-песочница: не индексируется поисковиками (дубль scanrecipe.ru)
cat > dist/robots.txt <<'EOF'
User-agent: *
Disallow: /
EOF
for f in dist/index.html dist/404.html; do
  if ! grep -q 'name="robots"' "$f"; then
    sed -i 's#<head>#<head>\n    <meta name="robots" content="noindex, nofollow" />#' "$f"
  fi
done
# CNAME зеркала (в public/ лежит CNAME боевого домена — подменяем)
echo "scanrecipe.online" > dist/CNAME

echo "[2/3] Коммит зеркала: ${MSG}"
BUNDLE_ID=$(grep -o 'index-[^"]*\.js' dist/index.html | head -1)
cd dist
git init -q -b main 2>/dev/null || git init -q
git add -A
git -c user.name="deploy-bot" -c user.email="deploy@local" commit -qm "${MSG} (${BUNDLE_ID})" || echo "нет изменений для коммита"

echo "[3/3] Пуш в hopmyl/scanrecipe-online..."
git push -q --force "$REMOTE" main
cd ..
echo "Готово: https://scanrecipe.online  (бандл ${BUNDLE_ID})"
