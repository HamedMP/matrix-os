#!/usr/bin/env bash
set -euo pipefail

# Run only inside an unshared user and mount namespace. Never write host /etc.
# Runs the real repair step and the real matrix-support-access helper.
host_bin="$1"
active_key="$2"
other_key="$3"
scenario="$4"
fixture_dir="$(mktemp -d /tmp/matrix-support-repair.XXXXXX)"
trap 'rm -rf -- "$fixture_dir"' EXIT

# Copy the sources first: they may live below a directory mounted over here.
mkdir -p "$fixture_dir/src" "$fixture_dir/bin"
cp -- "$host_bin/matrix-ensure-support-login" "$host_bin/matrix-support-access" "$fixture_dir/src/"
cp -- "$active_key" "$fixture_dir/active.pub"
cp -- "$other_key" "$fixture_dir/other.pub"

# On Ubuntu 26.04 visudo is a link through /etc/alternatives, hidden below.
visudo_path="$(readlink -f "$(PATH="$PATH:/usr/sbin:/sbin" command -v visudo)")"
for dir in /etc /var /run /opt /usr/local; do mount -t tmpfs tmpfs "$dir"; chmod 0755 "$dir"; done
mkdir -p /etc/sudoers.d /var/lib /opt/matrix/bin /opt/matrix/env
chmod 0755 /etc/sudoers.d /var/lib
printf 'root:x:0:0:root:/root:/bin/bash\n' >/etc/passwd
printf 'root:x:0:\n' >/etc/group
printf 'root:*:20000:0:99999:7:::\n' >/etc/shadow
printf 'root:*::\n' >/etc/gshadow
printf 'passwd: files\ngroup: files\nshadow: files\n' >/etc/nsswitch.conf

cat >"$fixture_dir/bin/useradd" <<'EOF'
#!/bin/sh
printf 'matrix-support:x:123:123::/var/lib/matrix-support:/bin/bash\n' >>/etc/passwd
printf 'matrix-support:x:123:\n' >>/etc/group
EOF
printf '#!/bin/sh\nexit 0\n' >"$fixture_dir/bin/usermod"
# The platform: answers only the machine's own credential, sent on stdin, at its own URL.
token=5d41402abc4b2a76b9719d911017c5925d41402abc4b2a76b9719d911017c592
machine_id=3f0c1f5e-6f2b-4c36-9d1c-0a7c5a0f9b11
cat >"$fixture_dir/bin/curl" <<CURL
#!/bin/bash
config="\$(cat)"
for arg in "\$@"; do [[ "\$arg" != *$token* ]] || exit 98; done
[[ " \$* " == *' --max-time '* ]] || exit 97
[[ "\$config" == *'authorization: Bearer $token'* ]] || exit 22
[ "\${*: -1}" = https://platform.example/vps/$machine_id/support-key ] || exit 22
[ -f "$fixture_dir/platform-response" ] || exit 7
cat "$fixture_dir/platform-response"
CURL
printf '#!/bin/sh\n[ ! -e "%s/sshd-broken" ]\n' "$fixture_dir" >"$fixture_dir/bin/sshd"
chmod 0755 "$fixture_dir/bin/"*
# After the chmod, which would follow the link to the real visudo.
ln -s "$visudo_path" "$fixture_dir/bin/visudo"
export PATH="$fixture_dir/bin:/usr/sbin:/usr/bin:/sbin:/bin"

install -m 0755 "$fixture_dir/src/matrix-ensure-support-login" "$fixture_dir/src/matrix-support-access" /opt/matrix/bin/
cp -- "$fixture_dir/active.pub" /opt/matrix/bin/matrix-support-public-key
managed_env() {
  printf '%s\n' "MATRIX_MACHINE_ID=$machine_id" "UPGRADE_TOKEN=$token" \
    'MATRIX_PLATFORM_REGISTER_URL=https://platform.example/vps/register' >/opt/matrix/env/host.env
}
managed_env
# platform_authorizes <public key file>|none|down|garbage
platform_authorizes() {
  case "$1" in
    none) printf '{"publicKey":null}' >"$fixture_dir/platform-response" ;;
    down) rm -f "$fixture_dir/platform-response" ;;
    garbage) printf '<html>maintenance</html>' >"$fixture_dir/platform-response" ;;
    *) printf '{"publicKey":"%s"}' "$(cat "$1")" >"$fixture_dir/platform-response" ;;
  esac
}
platform_authorizes "$fixture_dir/active.pub"
keys=/var/lib/matrix-support/.ssh/authorized_keys
repair() { bash /opt/matrix/bin/matrix-ensure-support-login; }
die() { echo "$scenario: $*" >&2; exit 1; }
assert_untouched() {
  [ ! -e "$keys" ] && ! getent passwd matrix-support >/dev/null && [ ! -e /etc/sudoers.d/matrix-support ] \
    || die 'support access was added'
}
assert_installed() {
  cmp -s "$fixture_dir/active.pub" "$keys" || die 'support key is not authorized'
  [ -f /etc/sudoers.d/matrix-support ] || die 'support sudo policy is missing'
}

case "$scenario" in
  managed-missing)
    repair; assert_installed
    repair; assert_installed
    ;;
  self-hosted)
    printf 'MATRIX_SELF_HOSTED=1\n' >>/opt/matrix/env/host.env
    repair; assert_untouched
    ;;
  legacy-self-hosted)
    printf 'MATRIX_MACHINE_ID=self-host-me\n' >/opt/matrix/env/host.env
    repair; assert_untouched
    ;;
  no-host-env)
    rm /opt/matrix/env/host.env
    repair; assert_untouched
    ;;
  no-bundled-key)
    : >/opt/matrix/bin/matrix-support-public-key
    repair; assert_untouched
    ;;
  existing-login)
    install -d -m 0700 /etc/matrix/support
    install -m 0644 "$fixture_dir/other.pub" /etc/matrix/support/public-key
    useradd
    install -d -m 0755 /var/lib/matrix-support/.ssh
    install -m 0644 "$fixture_dir/other.pub" "$keys"
    repair
    cmp -s "$fixture_dir/other.pub" "$keys" || die 'an existing key was replaced'
    cmp -s "$fixture_dir/other.pub" /etc/matrix/support/public-key || die 'the key source was replaced'
    ;;
  removed-after-install)
    repair; assert_installed
    sed -i '/^matrix-support:/d' /etc/passwd /etc/group
    rm -rf /var/lib/matrix-support /etc/sudoers.d/matrix-support /etc/matrix/support/public-key
    repair; assert_untouched
    ;;
  retry-after-failure)
    : >"$fixture_dir/sshd-broken"
    if repair 2>/dev/null; then die 'a failed install reported success'; fi
    [ ! -e "$keys" ] || die 'a failed install authorized a key'
    rm "$fixture_dir/sshd-broken"
    repair; assert_installed
    ;;
  platform-rotated)
    # An older release still carries a key the platform has since rotated out.
    platform_authorizes "$fixture_dir/other.pub"
    repair; assert_untouched
    [ ! -e /etc/matrix/support/login-repair-state ] || die 'a refused key recorded repair state'
    platform_authorizes "$fixture_dir/active.pub"
    repair; assert_installed
    ;;
  platform-no-key)
    platform_authorizes none
    repair; assert_untouched
    ;;
  platform-unreachable)
    for answer in down garbage; do
      platform_authorizes "$answer"
      if repair 2>/dev/null; then die "an unconfirmed key ($answer) reported success"; fi
      assert_untouched
    done
    platform_authorizes "$fixture_dir/active.pub"
    repair; assert_installed
    ;;
  pending-stale-key)
    # An earlier attempt authorized a key that was rotated out before it finished.
    install -d -m 0700 /etc/matrix/support
    printf 'pending\n' >/etc/matrix/support/login-repair-state
    install -m 0644 "$fixture_dir/other.pub" /etc/matrix/support/public-key
    useradd
    install -d -m 0755 /var/lib/matrix-support /var/lib/matrix-support/.ssh
    install -m 0644 "$fixture_dir/other.pub" "$keys"
    printf 'matrix-support ALL=(ALL:ALL) NOPASSWD:ALL\n' >/etc/sudoers.d/matrix-support
    cp -- "$fixture_dir/other.pub" /opt/matrix/bin/matrix-support-public-key
    platform_authorizes down
    if repair 2>/dev/null; then die 'an unconfirmed resume reported success'; fi
    cmp -s "$fixture_dir/other.pub" "$keys" || die 'an unconfirmed answer changed the login'
    platform_authorizes "$fixture_dir/active.pub"
    repair
    [ ! -e "$keys" ] && [ ! -e /etc/matrix/support/public-key ] && [ ! -e /etc/sudoers.d/matrix-support ] \
      || die 'a rotated-out key stayed authorized'
    [ "$(cat /etc/matrix/support/login-repair-state)" = pending ] || die 'the repair stopped being pending'
    cp -- "$fixture_dir/active.pub" /opt/matrix/bin/matrix-support-public-key
    repair; assert_installed
    cmp -s "$fixture_dir/active.pub" /etc/matrix/support/public-key || die 'the key source was not replaced'
    ;;
  pending-stale-key-empty-bundle)
    # A release built without a key must still take back a rotated-out key
    # that an unfinished attempt authorized.
    install -d -m 0700 /etc/matrix/support
    printf 'pending\n' >/etc/matrix/support/login-repair-state
    install -m 0644 "$fixture_dir/other.pub" /etc/matrix/support/public-key
    useradd
    install -d -m 0755 /var/lib/matrix-support /var/lib/matrix-support/.ssh
    install -m 0644 "$fixture_dir/other.pub" "$keys"
    printf 'matrix-support ALL=(ALL:ALL) NOPASSWD:ALL\n' >/etc/sudoers.d/matrix-support
    : >/opt/matrix/bin/matrix-support-public-key
    platform_authorizes down
    if repair 2>/dev/null; then die 'an unconfirmed resume reported success'; fi
    cmp -s "$fixture_dir/other.pub" "$keys" || die 'an unconfirmed answer changed the login'
    platform_authorizes none
    repair
    [ ! -e "$keys" ] && [ ! -e /etc/matrix/support/public-key ] && [ ! -e /etc/sudoers.d/matrix-support ] \
      || die 'a rotated-out key stayed authorized under a release without a key'
    [ "$(cat /etc/matrix/support/login-repair-state)" = pending ] || die 'the repair stopped being pending'
    ;;
  pending-staged-rotation)
    # An operator who staged a rotation owns the login from then on: an update
    # must not take it back, even when the bundle carries the retired key.
    install -d -m 0700 /etc/matrix/support
    printf 'pending\n' >/etc/matrix/support/login-repair-state
    install -m 0644 "$fixture_dir/other.pub" /etc/matrix/support/public-key
    install -m 0644 "$fixture_dir/active.pub" /etc/matrix/support/candidate-public-key
    useradd
    install -d -m 0755 /var/lib/matrix-support /var/lib/matrix-support/.ssh
    cat "$fixture_dir/other.pub" "$fixture_dir/active.pub" >"$keys"
    printf 'matrix-support ALL=(ALL:ALL) NOPASSWD:ALL\n' >/etc/sudoers.d/matrix-support
    cp -- "$fixture_dir/other.pub" /opt/matrix/bin/matrix-support-public-key
    cp -- "$keys" "$fixture_dir/keys-before"
    platform_authorizes "$fixture_dir/active.pub"
    repair
    cmp -s "$fixture_dir/keys-before" "$keys" && [ -e /etc/sudoers.d/matrix-support ] \
      && [ -e /etc/matrix/support/candidate-public-key ] || die 'a staged rotation was taken back'
    [ "$(cat /etc/matrix/support/login-repair-state)" = done ] || die 'the repair did not hand over to the operator'
    ;;
  symlinked-key)
    mv /opt/matrix/bin/matrix-support-public-key /opt/matrix/real-key
    ln -s /opt/matrix/real-key /opt/matrix/bin/matrix-support-public-key
    if repair 2>/dev/null; then die 'a symlinked key was accepted'; fi
    assert_untouched
    ;;
  *) echo "unknown scenario: $scenario" >&2; exit 2 ;;
esac
