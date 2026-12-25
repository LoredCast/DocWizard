"""The API for a service around DocWizard (§13.8), such as one that sells more storage.

DocWizard knows accounts and limits, not prices or payments. Such a service signs in with
``hosting.service_key`` as a bearer token and sets an account's limits. People reach it from their
settings through ``/account/plan``, which sends them to ``hosting.account_url`` with a ticket: who
they are, signed with the same key and valid for a minute.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from urllib.parse import urlencode

from ..http.request import HTTPError, Request, bad_request, not_found
from ..http.response import Response, json_response, redirect
from ..projects import service as svc
from ..render.scheduler import this_month

TICKET_SECONDS = 60


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def sign_ticket(key: str, claims: dict) -> str:
    body = b64(json.dumps(claims, separators=(",", ":"), ensure_ascii=False).encode())
    mac = hmac.new(key.encode(), b"docwizard-ticket:" + body.encode(), hashlib.sha256).digest()
    return f"{body}.{b64(mac)}"


def _whole(value, name: str, low: int, high: int, *, empty: bool) -> int | None:
    if value is None and empty:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise bad_request(f"{name} must be a whole number from {low} to {high}.")
    return value


# Name in the API -> column and what it may be.
LIMITS = {
    "quotaBytes": ("quota_bytes", lambda v: _whole(v, "quotaBytes", 0, 10**15, empty=True)),
    "renderPriority": ("render_priority", lambda v: _whole(v, "renderPriority", -10, 10, empty=False)),
    "renderSecondsMonth": ("render_seconds_month", lambda v: _whole(v, "renderSecondsMonth", 0, 10**9, empty=True)),
    "renderTimeoutSeconds": ("render_timeout_seconds",
                             lambda v: _whole(v, "renderTimeoutSeconds", 10, 3600, empty=True)),
}


def register(app) -> None:
    cfg = app.cfg.hosting

    def authorize(req: Request) -> None:
        if not cfg.service_key:
            raise not_found("This page doesn't exist.")
        scheme, _, token = req.headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(token.strip().encode(), cfg.service_key.encode()):
            raise HTTPError(401, "unauthenticated", "The service key is missing or wrong.")

    async def describe(user_id: int) -> dict:
        def load(c):
            row = c.execute("SELECT u.*, r.seconds, r.renders FROM users u LEFT JOIN render_usage r"
                            " ON r.user_id = u.id AND r.month = ? WHERE u.id = ?", (this_month(), user_id)).fetchone()
            return row, svc.user_storage_bytes(c, user_id) if row else 0

        row, used = await app.db.read(load)
        if row is None:
            raise not_found("No such account.")
        return {"id": row["id"], "username": row["username"], "email": row["email"],
                "emailVerified": row["email_verified_at"] is not None, "active": bool(row["active"]),
                "plan": row["plan_name"], "storageBytes": used,
                "renderSeconds": round(row["seconds"] or 0, 1), "renders": row["renders"] or 0,
                "limits": {name: row[column] for name, (column, _) in LIMITS.items()}}

    def account_id(req: Request) -> int:
        try:
            return int(req.param("id"))
        except ValueError:
            raise not_found("No such account.") from None

    async def get_account(req: Request) -> Response:
        authorize(req)
        return json_response(await describe(account_id(req)))

    async def set_limits(req: Request) -> Response:
        authorize(req)
        uid = account_id(req)
        body = await req.json()
        if not isinstance(body, dict):
            raise bad_request("Send a JSON object.")
        unknown = set(body) - set(LIMITS) - {"plan"}
        if unknown:
            raise bad_request(f"Unknown limit: {', '.join(sorted(unknown))}.")
        values = {column: check(body[name]) for name, (column, check) in LIMITS.items() if name in body}
        if "plan" in body:
            plan = body["plan"]
            if plan is not None and not (isinstance(plan, str) and 0 < len(plan) <= 40):
                raise bad_request("plan must be a short name or null.")
            values["plan_name"] = plan
        if values:
            def work(c):
                done = c.execute(f"UPDATE users SET {', '.join(f'{k} = ?' for k in values)} WHERE id = ?",
                                 (*values.values(), uid)).rowcount
                if done:
                    c.execute("INSERT INTO audit_log(actor, action, target, meta_json) VALUES ('service',"
                              " 'user.limits', ?, ?)", (f"user:{uid}", json.dumps(body)))

            await app.db.write(work)
            app.quotas.forget(uid)
        return json_response(await describe(uid))

    async def plan(req: Request) -> Response:
        """Take the person to the service's account page, signed in there."""
        if not cfg.account_url:
            raise not_found("This page doesn't exist.")
        user = req.user
        ticket = sign_ticket(cfg.service_key, {
            "id": user.id, "name": user.username, "email": user.email if user.email_verified else None,
            "lang": app.lang_of(req), "exp": int(time.time()) + TICKET_SECONDS, "nonce": secrets.token_urlsafe(16)})
        resp = redirect(f"{cfg.account_url}{'&' if '?' in cfg.account_url else '?'}{urlencode({'ticket': ticket})}")
        resp.set_header("cache-control", "no-store")
        resp.set_header("referrer-policy", "no-referrer")
        return resp

    r = app.router
    r.add("GET", "/api/service/accounts/{id}", get_account, auth=False, no_session=True, host_any=True)
    r.add("PUT", "/api/service/accounts/{id}/limits", set_limits, auth=False, no_session=True, host_any=True,
          csrf_exempt=True)
    r.add("GET", "/account/plan", plan)
