# OPEN QUESTIONS

Decisions deliberately deferred. Each is recorded with the evidence behind it so Phase 2
does not re-litigate from scratch.

---

## Q1 — One viewer per session, or allow multiple attaches?

**Current:** multiple attaches allowed. tmux supports it; two clients on one session see
the same screen and both can type. The operator is single-user, so collisions are
unlikely, but a phone + laptop open simultaneously will fight.

**Decide after real use:** if it becomes annoying, add a per-session mutex in the server
(reject a second WS with `4409`) or force `tmux attach -r` (read-only) for extra viewers.

---

## Q2 — What happens when the browser sleeps or the network blips?

**Current:** the socket drops, tmux detaches, `pi` keeps running; the client reconnects
with backoff and reattaches. Output produced while disconnected is **lost to the browser**
(the tmux scrollback still has it).

**Options for Phase 2**

- (a) Accept the gap; reconnect shows current screen only. *(cheap)*
- (b) Server-side ring buffer of recent bytes, replayed on reconnect. *(fragile: replaying
  raw escape sequences into a fresh terminal can corrupt state)*
- (c) `tmux capture-pane -p` on reconnect to repaint the screen, then live bytes. *(most
  correct; needs a repaint/clear sent first)*

Recommendation: (a) for Phase 1, consider (c) if it actually hurts.

---

## Q3 — If container creation is added later, the security model must change

`POST=1` is required for `exec` (SECURITY §2.1–2.2), and upstream's prefix-based allowlist
would then permit `POST /containers/create`. Phase 1 closes that hole with
`proxy/deny-overlay.cfg`, which is spliced in before the allow rules and covered by
`proxy/test_overlay.py`.

Adding a create feature therefore means **deliberately weakening a tested control**:

- Relax the overlay for exactly `POST /containers/create` — not the whole prefix.
- Validate the **entire** create payload server-side (`Binds`, `Privileged`, `CapAdd`,
  `HostConfig`, image allowlist). Never forward a client-supplied payload.
- Extend `proxy/test_overlay.py` so the create path is asserted as *newly* allowed while
  `delete`/`update`/`kill` stay denied.

This is the single most important constraint carried forward.

---

## Q4 — Auth

**Current:** none. Port bound to `127.0.0.1` on the host, single operator.

**Trigger to revisit:** the moment the port is reachable from another machine, or if the
host is multi-user. Minimum viable: a `HARNESS_TOKEN` compared on every REST call and on
WS handshake (query param or `Sec-WebSocket-Protocol`).

---

## Q5 — Should the browser ever see more than one terminal at a time?

Splits and multiple panes are tmux's job today (and `C-a |` works through the web socket
because it is a real TTY). A native multi-pane web layout would duplicate tmux poorly.

**Current answer:** no. Use tmux splits.

---

## Q6 — Persisting the target list

**Current:** `.env` (`TARGET_CONTAINERS`). Simple, immutable, no state store.

If the list needs to change without a redeploy, the next step is a small JSON file in a
volume — **not** auto-discovery of every container on the host, which would silently widen
the allowlist beyond what the operator intends.

---

## Q7 — Does the target need any change at all?

**Current answer: no.** No label, no rebuild, no `tmux.conf` change, no new mount.
Verified against the existing container: `tmux` + `pi` in a TTY is sufficient.

If a future phase wants structured events (instead of a terminal mirror), that is when
`pi --mode rpc` enters — and then the "same session as before" property is lost, which is
the reason it was rejected. Revisit only with a concrete need for structured output.
