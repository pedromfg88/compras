#!/usr/bin/env bash
# Procura segredos escritos diretamente no código do Apps Script.
# O repositório é público: corre isto antes de cada commit em apps-script/src.
set -u
cd "$(dirname "$0")/src" || exit 1
padroes=(
  'secret_[A-Za-z0-9]{20,}'                       # token Notion (formato antigo)
  'ntn_[A-Za-z0-9]{20,}'                          # token Notion (formato atual)
  'APP_KEY[[:space:]]*[:=][[:space:]]*["'"'"'][^"'"'"']{6,}'   # chave da app em literal
  'Bearer[[:space:]]+[A-Za-z0-9._-]{20,}'         # cabeçalho Authorization em literal
)
encontrou=0
for p in "${padroes[@]}"; do
  if grep -rInE --exclude=.gitkeep "$p" . ; then encontrou=1; fi
done
if [ "$encontrou" -eq 1 ]; then
  echo
  echo "ATENÇÃO: há segredos no código. Passa-os para PropertiesService antes de fazer commit."
  exit 1
fi
echo "Sem segredos detetados."
