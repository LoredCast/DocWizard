"""Handlers for server-rendered pages."""

from __future__ import annotations


def register(app) -> None:
    from . import (account, admin, encrypted, integrations, layouts, lifecycle, misc, offline, oidc, projects, share, sites,
                   tokens, twostep)

    account.register(app)
    admin.register(app)
    encrypted.register(app)
    integrations.register(app)
    lifecycle.register(app)
    layouts.register(app)
    oidc.register(app)
    misc.register(app)
    offline.register(app)
    projects.register(app)
    share.register(app)
    sites.register(app)
    twostep.register(app)
    tokens.register(app)
