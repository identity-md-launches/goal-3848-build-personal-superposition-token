"""Second implementation of the wrapped format, over the `cryptography` package. Test only.

Reads one JSON request on stdin: {"op": "wrap", "pack", "pub"} or {"op": "unwrap", "wrapped", "priv"}.
Keys are raw 32-byte X25519 keys in base64, made for the test run.
"""
import json
import os
import sys
import zlib
from base64 import b64decode, b64encode

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

PACK, WRAP = b"bin:zkpack/v1", b"bin:zkpack-wrap/v1"


def kek(private, public):
    return AESGCM(HKDF(hashes.SHA256(), 32, None, WRAP).derive(private.exchange(public)))


def seal(aead, body, label):
    nonce = os.urandom(12)
    return b64encode(nonce + aead.encrypt(nonce, body, label)).decode()


def unseal(aead, blob, label):
    raw = b64decode(blob, validate=True)
    return aead.decrypt(raw[:12], raw[12:], label)


request = json.load(sys.stdin)
if request["op"] == "wrap":
    ephemeral = X25519PrivateKey.generate()
    public = ephemeral.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    recipient = X25519PublicKey.from_public_bytes(b64decode(request["pub"]))
    content_key = os.urandom(32)
    body = zlib.compress(json.dumps(request["pack"], sort_keys=True).encode(), 9)
    result = {
        "schema": "bin:zkpack-wrapped/v1",
        "eph": b64encode(public).decode(),
        "wrapped_key": seal(kek(ephemeral, recipient), content_key, WRAP),
        "sealed": seal(AESGCM(content_key), body, PACK),
        "primitive": "informational",
    }
else:
    wrapped = request["wrapped"]
    private = X25519PrivateKey.from_private_bytes(b64decode(request["priv"]))
    ephemeral = X25519PublicKey.from_public_bytes(b64decode(wrapped["eph"]))
    content_key = unseal(kek(private, ephemeral), wrapped["wrapped_key"], WRAP)
    result = json.loads(zlib.decompress(unseal(AESGCM(content_key), wrapped["sealed"], PACK)))
json.dump(result, sys.stdout)
