#!/usr/bin/python3 -I
"""Root-only, encrypted, per-machine host token activation."""
import base64
import hashlib
import json
import fcntl
import os
import re
import stat
import sys
import tempfile

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ENV_PATH = '/opt/matrix/env/host.env'
KEY_PATH = '/opt/matrix/env/runtime-token-rotation.pem'
TOKEN_KEYS = {
    'sync': 'MATRIX_SYNC_RUNTIME_TOKEN',
    'fundedAi': 'MATRIX_FUNDED_AI_RUNTIME_TOKEN',
    'speech': 'MATRIX_PLATFORM_SPEECH_RUNTIME_TOKEN',
}


def read_regular(path, maximum, root_only=False):
    info = os.lstat(path)
    if not stat.S_ISREG(info.st_mode) or info.st_size > maximum or info.st_mode & 0o022:
        raise ValueError('Unsafe rotation file')
    if root_only and (info.st_mode & 0o077 or (os.geteuid() == 0 and info.st_uid != 0)):
        raise ValueError('Unsafe rotation key')
    with open(path, 'rb') as file:
        value = file.read(maximum + 1)
    if len(value) > maximum:
        raise ValueError('Unsafe rotation file')
    return value


def decode(value):
    if not isinstance(value, str) or len(value) > 8192 or not re.fullmatch(r'[A-Za-z0-9+/]+={0,2}', value):
        raise ValueError('Invalid rotation envelope')
    return base64.b64decode(value, validate=True)


def one_value(lines, key):
    values = [line[len(key) + 1:] for line in lines if line.startswith(key + '=')]
    if len(values) != 1:
        raise ValueError('Invalid host environment')
    return values[0]


def host_verifier_digest(env_path):
    lines = read_regular(env_path, 65536).decode('utf-8').split('\n')
    return hashlib.sha256(one_value(lines, 'UPGRADE_TOKEN').encode('utf-8')).hexdigest()


def apply_rotation(env_path, key_path, envelope_path):
    return with_host_env_lock(env_path, lambda: _apply_rotation_unlocked(env_path, key_path, envelope_path))


def apply_rollback_rotation(env_path, payload):
    if not isinstance(payload, dict) or set(payload) != {'machineId', 'runtimeSlot', 'epoch', 'tokens'}:
        raise ValueError('Invalid rollback rotation payload')
    return with_host_env_lock(env_path, lambda: _install_runtime_credentials(env_path, payload, True))


def with_host_env_lock(env_path, apply):
    # All managed host.env writers share this lock so independent features and
    # runtime-token rotation cannot overwrite one another's assignments.
    lock = os.open(os.path.join(os.path.dirname(os.path.abspath(env_path)), '.host.env.funded-repair.lock'),
                   os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(lock)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or stat.S_IMODE(info.st_mode) != 0o600 or (os.geteuid() == 0 and info.st_uid != 0)):
            raise ValueError('Unsafe host environment lock')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return apply()
    finally:
        os.close(lock)


def _apply_rotation_unlocked(env_path, key_path, envelope_path):
    private_key = serialization.load_pem_private_key(read_regular(key_path, 8192, True), password=None)
    envelope = json.loads(read_regular(envelope_path, 65536))
    if not isinstance(envelope, dict) or set(envelope) != {'version', 'encryptedKey', 'nonce', 'ciphertext', 'tag'} or envelope['version'] != 1:
        raise ValueError('Invalid rotation envelope')
    key = private_key.decrypt(decode(envelope['encryptedKey']), padding.OAEP(
        mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None,
    ))
    nonce = decode(envelope['nonce'])
    tag = decode(envelope['tag'])
    if len(key) != 32 or len(nonce) != 12 or len(tag) != 16:
        raise ValueError('Invalid rotation envelope')
    payload = json.loads(AESGCM(key).decrypt(nonce, decode(envelope['ciphertext']) + tag, None))
    return _install_runtime_credentials(env_path, payload, False)


def _install_runtime_credentials(env_path, payload, rollback):
    tokens = payload.get('tokens') if isinstance(payload, dict) else None
    if (not isinstance(payload, dict) or not isinstance(payload.get('machineId'), str) or
            not isinstance(payload.get('runtimeSlot'), str) or
            not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', payload['machineId']) or
            not re.fullmatch(r'[a-z0-9-]{1,32}', payload['runtimeSlot']) or
            type(payload.get('epoch')) is not int or not 2 <= payload['epoch'] <= 2147483647 or
            not isinstance(tokens, dict) or set(tokens) != set(TOKEN_KEYS) or
            any(not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{64}', token) for token in tokens.values())):
        raise ValueError('Invalid rotation payload')

    lines = read_regular(env_path, 65536).decode('utf-8').split('\n')
    if (one_value(lines, 'MATRIX_MACHINE_ID') != payload['machineId'] or
            one_value(lines, 'MATRIX_RUNTIME_SLOT') != payload['runtimeSlot']):
        raise ValueError('Rotation target does not match this host')
    if rollback and (payload['runtimeSlot'] != 'primary' or one_value(lines, 'MATRIX_SERVER_PROVIDER') != 'metal'):
        raise ValueError('Invalid rollback rotation target')
    epochs = [line for line in lines if line.startswith('MATRIX_RUNTIME_TOKEN_EPOCH=')]
    if len(epochs) > 1:
        raise ValueError('Invalid host environment')
    current_epoch = int(epochs[0].split('=', 1)[1]) if epochs else 1
    replacements = {key_name: tokens[field] for field, key_name in TOKEN_KEYS.items()}
    replacements['MATRIX_RUNTIME_TOKEN_EPOCH'] = str(payload['epoch'])
    if rollback and payload['epoch'] == current_epoch:
        if any(one_value(lines, key) != value for key, value in replacements.items()):
            raise ValueError('Installed runtime token epoch does not match rollback payload')
        return current_epoch
    if payload['epoch'] != current_epoch + 1:
        raise ValueError('Unexpected runtime token epoch')
    missing = []
    for key, value in replacements.items():
        count = sum(line.startswith(key + '=') for line in lines)
        if count > 1 or (not rollback and count == 0 and key != 'MATRIX_RUNTIME_TOKEN_EPOCH'):
            raise ValueError('Invalid host environment')
        if count == 0:
            missing.append(key + '=' + value)
    next_lines = [line.split('=', 1)[0] + '=' + replacements[line.split('=', 1)[0]]
                  if line.split('=', 1)[0] in replacements else line for line in lines]
    index = len(next_lines) - 1 if next_lines[-1] == '' else len(next_lines)
    next_lines[index:index] = missing

    original = os.lstat(env_path)
    directory = os.path.dirname(os.path.abspath(env_path))
    descriptor, temporary = tempfile.mkstemp(prefix='.host.env.rotation-', dir=directory)
    try:
        with os.fdopen(descriptor, 'wb') as file:
            os.fchmod(file.fileno(), stat.S_IMODE(original.st_mode))
            os.fchown(file.fileno(), original.st_uid, original.st_gid)
            file.write('\n'.join(next_lines).encode('utf-8'))
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, env_path)
        directory_fd = os.open(directory, os.O_RDONLY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return payload['epoch']


def main():
    if os.geteuid() != 0:
        raise ValueError('Root is required')
    if len(sys.argv) == 2 and sys.argv[1] == 'init':
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        private_pem = private_key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        descriptor = os.open(KEY_PATH, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, 'wb') as file:
            file.write(private_pem)
            file.flush()
            os.fsync(file.fileno())
        sys.stdout.buffer.write(private_key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo,
        ))
        return
    if len(sys.argv) == 2 and sys.argv[1] == 'public-key':
        private_key = serialization.load_pem_private_key(read_regular(KEY_PATH, 8192, True), password=None)
        sys.stdout.buffer.write(private_key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo,
        ))
        return
    if len(sys.argv) == 2 and sys.argv[1] == 'verifier-digest':
        print(host_verifier_digest(ENV_PATH))
        return
    if len(sys.argv) == 3 and sys.argv[1] == 'apply':
        epoch = apply_rotation(ENV_PATH, KEY_PATH, sys.argv[2])
        print(f'Runtime token epoch {epoch} installed. Restart dependent services.')
        return
    if len(sys.argv) == 2 and sys.argv[1] == 'apply-free-rollback':
        payload = sys.stdin.buffer.read(4097)
        if len(payload) > 4096:
            raise ValueError('Invalid rollback rotation payload')
        apply_rollback_rotation(ENV_PATH, json.loads(payload))
        return
    raise ValueError('Invalid runtime token rotation command')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Runtime token rotation failed.', file=sys.stderr)
        sys.exit(1)
