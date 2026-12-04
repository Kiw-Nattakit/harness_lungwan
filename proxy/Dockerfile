# ── docker-socket-proxy + deny overlay ─────────────────────────────────
#
# Upstream's prefix-based allowlist permits POST /containers/create once
# POST=1 and CONTAINERS=1 are set (required for `docker exec`). This image
# splices an explicit deny block into the ruleset BEFORE the allow rules so
# container creation/removal stays impossible.
#
# See proxy/deny-overlay.cfg for the full rationale and the upstream test
# that documents the gap.
FROM tecnativa/docker-socket-proxy:3.4

USER root

COPY proxy/allow-workspaces.cfg /tmp/allow-workspaces.cfg
COPY proxy/deny-overlay.cfg /tmp/deny-overlay.cfg

# Insert the overlay immediately after the global POST gate line, i.e. before
# every `http-request allow` rule. The anchor is the `http-request deny unless
# METH_GET` line, which is stable in the upstream template.
#
# NOTE: the awk program is a single physical line. A multi-line awk body cannot
# use Dockerfile `\` continuations, because that removes the newlines awk needs
# as statement separators (and a `#` comment mid-RUN also breaks the continuation).
# Two-pass injection:
#   1. allow-workspaces  BEFORE the global method gate (DELETE needs to pass)
#   2. deny-overlay      AFTER the gate, so it wins over upstream's allow rules
RUN set -eu; \
    tpl=/usr/local/etc/haproxy/haproxy.cfg.template; \
    anchor='http-request deny unless METH_GET'; \
    grep -q "$anchor" "$tpl" || { echo "ERROR: anchor line not found in $tpl" >&2; exit 1; }; \
    awk -v overlay=/tmp/allow-workspaces.cfg '{ if ($0 ~ /http-request deny unless METH_GET/ && !pre) { while ((getline line < overlay) > 0) print line; close(overlay); pre = 1 } print }' "$tpl" > /tmp/haproxy.cfg.allow; \
    mv /tmp/haproxy.cfg.allow "$tpl"; \
    awk -v overlay=/tmp/deny-overlay.cfg '{ print } $0 ~ /http-request deny unless METH_GET/ && !done { while ((getline line < overlay) > 0) print line; close(overlay); done = 1 }' "$tpl" > /tmp/haproxy.cfg.deny; \
    mv /tmp/haproxy.cfg.deny "$tpl"; \
    rm /tmp/allow-workspaces.cfg /tmp/deny-overlay.cfg; \
    grep -q '/containers/(create|prune)' "$tpl" || { echo "ERROR: deny overlay not injected" >&2; exit 1; }; \
    grep -q 'name=harness-ws-' "$tpl" || { echo "ERROR: workspace allow not injected" >&2; exit 1; }; \
    awk '/name=harness-ws-/{a=NR} /http-request deny unless METH_GET/{g=NR} END{exit !(a && g && a < g)}' "$tpl" || { echo "ERROR: allow rules must precede the method gate" >&2; exit 1; }; \
    echo "allow + deny overlays injected OK"

# Health/entry behaviour unchanged from upstream.
USER root
