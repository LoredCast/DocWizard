"""Who sent a request, when it came through proxies (§7.2).

Each proxy appends the address it got the connection from to ``X-Forwarded-For``, but the
client can send the header too, so only what trusted proxies appended counts. Reading from
the right, the first address that isn't one of ours is the client.
"""

from __future__ import annotations

import ipaddress

# What Caddy calls private_ranges, so one setting works for both (DOCWIZARD_TRUSTED_PROXIES).
PRIVATE_RANGES = ("127.0.0.0/8", "::1/128", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fd00::/8")


def parse_networks(value: str | list[str]) -> list:
    """Addresses and networks separated by spaces or commas; ``private_ranges`` stands for the private ones."""
    names = value.replace(",", " ").split() if isinstance(value, str) else value
    out = []
    for name in names:
        try:
            out += [ipaddress.ip_network(n, strict=False) for n in (PRIVATE_RANGES if name == "private_ranges" else [name])]
        except ValueError:
            raise ValueError(f"[server] trusted_proxies: {name!r} is not an address, a network or private_ranges") from None
    return out


def _address(text: str):
    """The address in one entry of the header, which some proxies write with a port."""
    text = text.strip()
    if text.startswith("["):
        text = text[1:].split("]", 1)[0]
    elif text.count(":") == 1:
        text = text.split(":", 1)[0]
    try:
        ip = ipaddress.ip_address(text)
    except ValueError:
        return None
    return getattr(ip, "ipv4_mapped", None) or ip


def client_ip(forwarded: str, peer: str, trusted: list) -> str:
    """The client's address. *peer* is who connected to the app, empty on a Unix socket."""
    hops = [h for h in forwarded.split(",") if h.strip()] + ([peer] if peer else [])
    last = ""
    for hop in reversed(hops):
        ip = _address(hop)
        if ip is None:
            break  # not written by a proxy of ours
        last = str(ip)
        if not any(ip in net for net in trusted):
            break
    return last


def throttle_key(ip: str) -> str:
    """The part of an address that one client can't easily change: a whole IPv4 address, or the /64
    network of an IPv6 address."""
    addr = _address(ip)
    if addr is None or addr.version == 4:
        return ip
    return str(ipaddress.ip_network((addr, 64), strict=False))
