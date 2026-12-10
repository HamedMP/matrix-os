# Customer VPS support SSH access

New customer and recovery VPSes use a separate `matrix-support` login. The
platform must receive `MATRIX_SUPPORT_SSH_PUBLIC_KEY`, one ordinary Ed25519
public key, through protected deployment configuration. Production Cloud Run
binds `matrix-support-ssh-public-key:latest`; preview binds
`matrix-support-ssh-public-key-preview:latest`. Grant only the platform runtime
service account access to the matching secret. The private half stays in the
operator credential store and never enters Cloud Run, cloud-init, a VPS, or Git.
The Hetzner `HETZNER_SSH_KEY_NAME` root key is independent of this login.

Before enabling new provisioning, verify the selected secret version is active
and contains exactly one Ed25519 public key. A missing or invalid key makes the
platform reject provisioning before the Hetzner create call. The public key
appears in provider user data and in root-owned
`/etc/matrix/support/public-key`; no private key is delivered. Cloud-init then
runs `/usr/local/libexec/matrix-support-access install`. It fails bootstrap if
the helper is absent or its ownership, key, SSH, or sudo checks fail.

## Login and runtime access

On a fresh disposable VPS, offer only the dedicated support credential:

```sh
ssh -i <support-private-key> -o IdentitiesOnly=yes -o PreferredAuthentications=publickey matrix-support@<vps-ip>
id
sudo -iu matrix
```

The `matrix` account owns `/home/matrix/home` and the owner runtime. The
support account is separate from `matrix` and has no Docker group membership;
the helper deliberately grants it root sudo for host recovery. To inspect a
different local account, use `sudo -iu <user>` after checking that the account
exists with `getent passwd <user>`. Do not assume the account name from a
customer handle or copy credentials between users. Record support access under
the operator incident or ticket.

## Rotation

Install the new public half, as root, into
`/etc/matrix/support/candidate-public-key` with owner `root:root` and mode
`0644`. Run `sudo /usr/local/libexec/matrix-support-access stage-rotation`.
This leaves both public keys authorized. Open a **new** SSH session offering
only the candidate private credential, then compare its public key fingerprint
with `ssh-keygen -lf <candidate-public-key>`. After that successful login,
run `sudo /usr/local/libexec/matrix-support-access finalize-rotation
<verified-SHA256-fingerprint>`. Finalization removes the old key. Keep the old
private credential until candidate verification and finalization succeed.
Updating the platform secret alone affects new VPSes, not existing machines.

## Failure and recovery

For a new VPS that did not register, inspect `cloud-init status --long`,
`/var/log/cloud-init-output.log`, and the provisioning job. A missing platform
key is repaired in protected platform configuration before retry. If the helper
fails after the server is created, keep the VPS isolated; inspect the exact
failure, correct prerequisites or the root-owned source, and rerun the helper
as root before testing a fresh login. Do not relax account ownership or replace
the key with a root/customer key. Existing customer VPSes are never modified
by the new provisioning path.

## Machines provisioned before the support login

A host bundle built with `MATRIX_SUPPORT_SSH_PUBLIC_KEY` installs the login on a
platform-managed VPS that never had it, without a reboot. The release workflow
reads the key from the repository variable of the same name; while it is unset,
bundles carry an empty key and the step does nothing. The variable may hold the
`.pub` file as written by `ssh-keygen`: the build drops its final line break but
still rejects a second key.

Before it installs anything, or resumes an unfinished attempt, the VPS asks the
platform which key it authorizes now (`GET /vps/<machine-id>/support-key`,
authenticated with the machine's own `UPGRADE_TOKEN`). It installs the bundled
key only when it matches that answer exactly, so an older release cannot bring
back a rotated-out key. When the answer differs, or the platform authorizes no
key, nothing is installed and the step is retried on a later update. An
unfinished attempt that had already authorized a different key has that key, its
source and its sudo rule removed. When the platform cannot be reached or answers
anything unexpected, nothing changes.

`matrix-ensure-support-login` runs as root during the update and records its
result in `/etc/matrix/support/login-repair-state`:

- `done`: the login was installed or already existed. Later updates leave it
  alone, so a login that was removed afterwards stays removed.
- `pending`: an attempt failed. The update itself continues, and the next update
  tries again.

Self-hosted computers are always skipped. Once the variable is set, every
managed machine that installs such a release is repaired, including machines
that update automatically. Verify on a disposable VPS and one reviewed machine
before promoting the release to `stable`, and test a fresh `matrix-support`
login after each reviewed deploy.
