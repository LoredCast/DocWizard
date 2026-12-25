#!/bin/sh
# Starts Caddy, with the DOCWIZARD_ variables of setups from before 0.4.0 under their new names.
for name in TRUSTED_PROXIES PUBLIC_ROBOTS APP_HOST PUBLISH_HOST; do
  eval "old=\${DOCWIZARD_$name-} new=\${DOKWIZARD_$name-}"
  [ -n "$old" ] && [ -z "$new" ] && export "DOKWIZARD_$name=$old"
done
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
