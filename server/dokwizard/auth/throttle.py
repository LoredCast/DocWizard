"""In-memory token buckets for login throttling (§13.2)."""

from __future__ import annotations

import hashlib
import time


MAX_KEYS = 100_000
MAX_KEY_LENGTH = 200


class TokenBucket:
    def __init__(self, capacity: float, refill_per_second: float):
        self.capacity = capacity
        self.rate = refill_per_second
        self._buckets: dict[str, tuple[float, float]] = {}

    def allow(self, key: str, cost: float = 1.0, now: float | None = None) -> bool:
        now = time.monotonic() if now is None else now
        if len(key) > MAX_KEY_LENGTH:
            key = hashlib.sha256(key.encode("utf-8", "surrogatepass")).hexdigest()
        tokens, last = self._buckets.get(key, (self.capacity, now))
        tokens = min(self.capacity, tokens + (now - last) * self.rate)
        ok = tokens >= cost
        self._buckets[key] = (tokens - cost if ok else tokens, now)
        if len(self._buckets) > MAX_KEYS:
            self._trim(now)
        return ok

    def _trim(self, now: float) -> None:
        """Make room: buckets that are full again say nothing. If that isn't enough, those that
        refused someone most recently matter most, so the fullest tenth goes."""
        self._buckets = {k: (t, last) for k, (t, last) in self._buckets.items()
                         if t + (now - last) * self.rate < self.capacity}
        if len(self._buckets) > MAX_KEYS * 9 // 10:
            fullest = sorted(self._buckets, key=lambda k: -(self._buckets[k][0] + (now - self._buckets[k][1]) * self.rate))
            for key in fullest[:len(self._buckets) - MAX_KEYS * 9 // 10]:
                del self._buckets[key]


def normalize_email(email: str | None) -> str:
    return (email or "").strip().lower()


class LoginThrottle:
    """Logins: 10 attempts per account and 30 per IP, refilling over 15 minutes.

    Registrations and password reset requests have buckets of their own, keyed by the
    address they come from and the email address or name they are for, so people who
    sign up at the same time never share one bucket for the whole server.

    Addresses come first: one that is out of tries can't use up anyone's account bucket.
    """

    def __init__(self) -> None:
        self.per_account = TokenBucket(10, 10 / 900)
        self.per_ip = TokenBucket(30, 30 / 900)
        # 10 new accounts per address an hour (a classroom behind one NAT signs up in bursts,
        # and the bucket refills), 3 per email address.
        self.register_ip = TokenBucket(10, 10 / 3600)
        self.register_email = TokenBucket(3, 3 / 3600)
        # Reset mails: 5 per address and 3 per account name or email address an hour.
        self.forgot_ip = TokenBucket(5, 5 / 3600)
        self.forgot_ident = TokenBucket(3, 3 / 3600)

    def allow(self, username: str, ip: str) -> bool:
        return self.per_ip.allow(ip) and self.per_account.allow(username.lower())

    def allow_register(self, ip: str, email: str | None = None) -> bool:
        email = normalize_email(email)
        return self.register_ip.allow(ip) and (not email or self.register_email.allow(email))

    def allow_forgot(self, ip: str, identifier: str) -> bool:
        ident = normalize_email(identifier)
        return self.forgot_ip.allow(ip) and (not ident or self.forgot_ident.allow(ident))
