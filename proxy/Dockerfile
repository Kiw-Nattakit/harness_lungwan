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

COPY proxy/deny-overlay.cfg /tmp/deny-overlay.cfg

# Insert the overlay immediately after the global POST gate line, i.e. before
# every `http-request allow` rule. The anchor is the `http-request deny unless
# METH_GET` line, which is stable in the upstream template.
#
# NOTE: the awk program is a single physical line. A multi-line awk body cannot
# use Dockerfile `\` continuations, because that removes the newlines awk needs
# as statement separators (and a `#` comment mid-RUN also breaks the continuation).
RUN set -eu; \
    tpl=/usr/local/etc/haproxy/haproxy.cfg.template; \
    anchor='http-request deny unless METH_GET'; \
    grep -q "$anchor" "$tpl" || { echo "ERROR: anchor line not found in $tpl" >&2; exit 1; }; \
    awk -v overlay=/tmp/deny-overlay.cfg '{ print } $0 ~ /http-request deny unless METH_GET/ && !done { while ((getline line < overlay) > 0) print line; close(overlay); done = 1 }' "$tpl" > /tmp/haproxy.cfg.template.new; \
    mv /tmp/haproxy.cfg.template.new "$tpl"; \
    rm /tmp/deny-overlay.cfg; \
    grep -q '/containers/(create|prune)' "$tpl" || { echo "ERROR: overlay not injected" >&2; exit 1; }; \
    echo "deny overlay injected OK"

# Health/entry behaviour unchanged from upstream.
USER root
