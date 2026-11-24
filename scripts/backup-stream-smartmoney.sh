#!/usr/bin/env bash
set -eo pipefail

AWS_PROFILE="do-tor1"
ENDPOINT="https://sgp1.digitaloceanspaces.com"
BUCKET_PREFIX="s3://missi/crypto"
DATE_STR="$(date '+%Y%m%d_%H%M%S')"
TARGET_NAME="crypto-bot-smartmoney-watch-${DATE_STR}.tar.gz"
TARGET_S3="${BUCKET_PREFIX}/${TARGET_NAME}"

echo "=== [1/4] Memastikan crypto-bot-smartmoney-worker mati ==="
systemctl --user stop crypto-bot-smartmoney-worker.service || true
systemctl --user disable crypto-bot-smartmoney-worker.service || true

echo ""
echo "=== [2/4] Streaming backup smartmoney-watch ke S3 (${TARGET_S3}) ==="
cd /home/bbliong/project/crypto-bot

(tar --warning=no-file-changed --ignore-failed-read -cf - data/smartmoney-watch 2>/dev/null || true) \
  | pigz -p 2 \
  | aws --profile "${AWS_PROFILE}" --endpoint-url "${ENDPOINT}" s3 cp - "${TARGET_S3}"

echo ""
echo "=== [3/4] Verifikasi file di S3 Spaces ==="
S3_LS=$(aws --profile "${AWS_PROFILE}" --endpoint-url "${ENDPOINT}" s3 ls "${TARGET_S3}" --human-readable)
echo "Hasil S3: ${S3_LS}"

# Pastikan ukuran tidak kosong (minimal 100KB)
FILE_SIZE_BYTES=$(aws --profile "${AWS_PROFILE}" --endpoint-url "${ENDPOINT}" s3 ls "${TARGET_S3}" | awk '{print $3}')
echo "Ukuran file backup: ${FILE_SIZE_BYTES} bytes"

if [ -n "${FILE_SIZE_BYTES}" ] && [ "${FILE_SIZE_BYTES}" -gt 100000 ]; then
  echo ""
  echo "=== [4/4] Backup Terverifikasi! Menghapus data/smartmoney-watch lokal ==="
  rm -rf data/smartmoney-watch
  mkdir -p data/smartmoney-watch
  echo '{"updatedAt": '"$(date +%s000)"', "mints": []}' > data/smartmoney-watch/bought-mints.json
  echo "Selesai dibersihkan!"
  echo ""
  echo "Kapasitas disk setelah pembersihan:"
  df -h /
else
  echo ""
  echo "PERINGATAN: Verifikasi S3 gagal atau ukuran file terlalu kecil (${FILE_SIZE_BYTES} bytes)."
  echo "Data lokal TIDAK dihapus untuk keamanan."
  exit 1
fi
