#!/usr/bin/env bash
set -euo pipefail

# 生成用于官方公网 IP HTTPS (:8443) 的 10 年期自签 CA 与服务端证书。
# 注意：ca.key 与 server.key 仅留在部署服务器本地，严禁提交到仓库。

SERVER_IP="${1:-47.116.3.34}"
OUT_DIR="${2:-./official-certs}"
mkdir -p "${OUT_DIR}"

cat > "${OUT_DIR}/ext.cnf" <<EOF
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:${SERVER_IP}
EOF

openssl genrsa -out "${OUT_DIR}/ca.key" 4096
chmod 600 "${OUT_DIR}/ca.key"
openssl req -x509 -new -nodes -key "${OUT_DIR}/ca.key" \
  -sha256 -days 3650 \
  -subj "/CN=Galgame Cloud Sync Official Root CA" \
  -out "${OUT_DIR}/ca.crt"

openssl genrsa -out "${OUT_DIR}/server.key" 2048
chmod 600 "${OUT_DIR}/server.key"
openssl req -new -key "${OUT_DIR}/server.key" \
  -subj "/CN=${SERVER_IP}" \
  -out "${OUT_DIR}/server.csr"

openssl x509 -req -in "${OUT_DIR}/server.csr" \
  -CA "${OUT_DIR}/ca.crt" -CAkey "${OUT_DIR}/ca.key" -CAcreateserial \
  -out "${OUT_DIR}/server.crt" -days 3650 -sha256 \
  -extfile "${OUT_DIR}/ext.cnf"

rm -f "${OUT_DIR}/server.csr" "${OUT_DIR}/ext.cnf"

echo "已生成官方自签证书："
echo "  服务端私钥 (保密): ${OUT_DIR}/server.key"
echo "  服务端证书 (反代): ${OUT_DIR}/server.crt"
echo "  公开 CA 证书 (填入 OFFICIAL_CLOUD_SERVER_CA_PEM): ${OUT_DIR}/ca.crt"
echo ""
echo "Nginx :8443 反代关键配置示例："
echo "  listen 8443 ssl;"
echo "  ssl_certificate     /etc/ssl/galgame-cloud/server.crt;"
echo "  ssl_certificate_key /etc/ssl/galgame-cloud/server.key;"
