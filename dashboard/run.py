"""
Dual-protocol launcher for the Student Safety Device Dashboard:
  - HTTP  on 0.0.0.0:3000 (laptop localhost access: http://localhost:3000/)
  - HTTPS on 0.0.0.0:3443 (phone LAN access: https://<LAN-IP>:3443/mobile,
    required by iOS Safari and Android Chrome for navigator.geolocation)
"""

from __future__ import annotations

import asyncio
import datetime
import ipaddress
from pathlib import Path

import uvicorn
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from dashboard.server import app, get_lan_ip

CERT_DIR = Path(__file__).resolve().parent / ".certs"
CERT_FILE = CERT_DIR / "mobile-cert.pem"
KEY_FILE = CERT_DIR / "mobile-key.pem"


def ensure_self_signed_cert() -> None:
    CERT_DIR.mkdir(parents=True, exist_ok=True)
    if CERT_FILE.exists() and KEY_FILE.exists():
        return

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name(
        [x509.NameAttribute(NameOID.COMMON_NAME, "Student Safety Device Local")]
    )
    san_list: list[x509.GeneralName] = [
        x509.DNSName("localhost"),
        x509.IPAddress(ipaddress.ip_address("127.0.0.1")),
    ]
    lan_ip = get_lan_ip()
    if lan_ip:
        san_list.append(x509.IPAddress(ipaddress.ip_address(lan_ip)))

    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=365))
        .add_extension(x509.SubjectAlternativeName(san_list), critical=False)
        .sign(key, hashes.SHA256())
    )

    KEY_FILE.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.TraditionalOpenSSL,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    CERT_FILE.write_bytes(cert.public_bytes(serialization.Encoding.PEM))


async def main() -> None:
    ensure_self_signed_cert()
    lan_ip = get_lan_ip() or "127.0.0.1"
    print(f"Laptop Dashboard : http://localhost:3000/")
    print(f"Phone GPS Tracker: https://{lan_ip}:3443/mobile")

    http_cfg = uvicorn.Config(app, host="0.0.0.0", port=3000, log_level="info")
    https_cfg = uvicorn.Config(
        app,
        host="0.0.0.0",
        port=3443,
        ssl_keyfile=str(KEY_FILE),
        ssl_certfile=str(CERT_FILE),
        log_level="info",
    )

    http_srv = uvicorn.Server(http_cfg)
    https_srv = uvicorn.Server(https_cfg)
    await asyncio.gather(http_srv.serve(), https_srv.serve())


if __name__ == "__main__":
    asyncio.run(main())
