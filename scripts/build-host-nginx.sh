#!/usr/bin/env bash
# Build the managed VPS nginx with a static OpenSSL that has ML-KEM (ENG-694).
# Sources come only from scripts/host-nginx-pins.json. Usage: build-host-nginx.sh <output>
set -euo pipefail

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
output="$(realpath -m "${1:?missing output path}")"
work="$(mktemp -d "${TMPDIR:-/tmp}/matrix-nginx-build.XXXXXX")"
smoke_pid=""
cleanup() {
  [ -z "$smoke_pid" ] || kill "$smoke_pid" 2>/dev/null || true
  rm -rf -- "$work"
}
trap cleanup EXIT
pin() { node -p "require('$scripts/host-nginx-pins.json').$1.$2"; }

# The isolated builder image carries these headers. GitHub runners may not.
if [ "${GITHUB_ACTIONS:-}" = true ] && { [ ! -f /usr/include/pcre2.h ] || [ ! -f /usr/include/zlib.h ]; }; then
  sudo timeout 120 apt-get update -qq
  sudo timeout 120 apt-get install -y --no-install-recommends libpcre2-dev zlib1g-dev
fi

for name in nginx openssl; do
  archive="$work/$name.tar.gz"
  curl --fail --location --proto '=https' --retry 3 --connect-timeout 10 --max-time 180 "$(pin "$name" url)" -o "$archive"
  printf '%s  %s\n' "$(pin "$name" sha256)" "$archive" | sha256sum -c -
  mkdir "$work/$name"
  tar -xzf "$archive" --strip-components=1 -C "$work/$name"
done

# nginx paths match Ubuntu's package, so the apt configuration, unit and log
# rotation apply to both binaries. Modules: only what the managed site and
# Ubuntu's nginx.conf use. A site that needs more fails validation on the host
# and stays on the apt binary.
disabled=()
for module in charset ssi userid access auth_basic mirror autoindex geo map split_clients referer fastcgi uwsgi scgi \
  grpc memcached limit_conn limit_req empty_gif browser upstream_hash upstream_ip_hash upstream_least_conn \
  upstream_random upstream_keepalive upstream_zone; do
  disabled+=("--without-http_${module}_module")
done
# OpenSSL reads its configuration from OPENSSLDIR as root, so this must be a
# system path, never the build directory that a user could create on the host.
openssl_options="--openssldir=/usr/lib/ssl no-module no-dso no-engine no-legacy no-tests no-docs no-dtls no-quic no-srp no-cms no-cmp no-ts no-comp"
hardening="-O2 -fstack-protector-strong -fstack-clash-protection -fcf-protection -D_FORTIFY_SOURCE=3"
cd "$work/nginx"
./configure --prefix=/usr/share/nginx --sbin-path=/usr/sbin/nginx --conf-path=/etc/nginx/nginx.conf \
  --http-log-path=/var/log/nginx/access.log --error-log-path=stderr --lock-path=/var/lock/nginx.lock \
  --pid-path=/run/nginx.pid --modules-path=/usr/lib/nginx/modules \
  --http-client-body-temp-path=/var/lib/nginx/body --http-proxy-temp-path=/var/lib/nginx/proxy \
  --with-http_ssl_module --with-http_v2_module --without-http-cache --without-http_upstream_sticky "${disabled[@]}" \
  --with-cc-opt="$hardening -fPIE" --with-ld-opt="-pie -Wl,-z,relro,-z,now" \
  --with-openssl=../openssl --with-openssl-opt="$openssl_options $hardening" >"$work/configure.log" \
  || { tail -20 "$work/configure.log" >&2; exit 1; }
make -j"$(nproc)" >"$work/make.log" 2>&1 || { tail -40 "$work/make.log" >&2; exit 1; }
strip objs/nginx

built="$(objs/nginx -V 2>&1)"
grep -Fqx "nginx version: nginx/$(pin nginx version)" <<<"$built"
grep -Eq "^built with OpenSSL $(pin openssl version) " <<<"$built"
if ldd objs/nginx | grep -E 'libssl|libcrypto|not found'; then
  echo "nginx must link OpenSSL statically" >&2
  exit 1
fi
openssl="$work/openssl/.openssl/bin/openssl"
[ "$("$openssl" version -d)" = 'OPENSSLDIR: "/usr/lib/ssl"' ]

# A real handshake with the defaults the managed site uses: no ssl_ecdh_curve.
"$openssl" req -x509 -newkey rsa:3072 -nodes -days 1 -subj /CN=smoke -config /dev/null \
  -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
cat >"$work/smoke.conf" <<EOF
daemon off; pid $work/smoke.pid; error_log $work/smoke.log; events {}
http { access_log off; client_body_temp_path $work/body; proxy_temp_path $work/proxy;
  server { listen unix:$work/smoke.sock ssl; ssl_certificate $work/cert.pem; ssl_certificate_key $work/key.pem; } }
EOF
objs/nginx -e "$work/smoke.log" -p "$work" -c "$work/smoke.conf" &
smoke_pid=$!
for _ in $(seq 50); do [ ! -S "$work/smoke.sock" ] || break; sleep 0.1; done
for group in X25519MLKEM768 X25519; do
  timeout 10 "$openssl" s_client -unix "$work/smoke.sock" -tls1_3 -groups "$group" </dev/null >"$work/handshake" 2>&1 || true
  grep -Eq "^(Negotiated TLS1.3 group|Peer Temp Key): $group(,|$)" "$work/handshake" \
    || { echo "the built nginx did not negotiate $group" >&2; tail -20 "$work/handshake" >&2; exit 1; }
done
install -D -m 0755 objs/nginx "$output"
printf '%s\n' "$built" | head -2
