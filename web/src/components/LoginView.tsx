/**
 * LoginView — the only screen shown before a session exists.
 *
 * Deliberately minimal: one token field. The token is the `HARNESS_TOKEN` the
 * operator configured; the server sets an HttpOnly cookie on success, so the
 * token itself is not kept in localStorage.
 */

import { useState } from "react";

import { login } from "../lib/auth";

export function LoginView({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await login(token.trim());
      setToken("");
      onLoggedIn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-box">
        <div className="brand">
          <span className="brand-mark" aria-hidden />
          <div className="brand-text">
            <h1>Harness LungWan</h1>
            <p className="sub">pi · web console</p>
          </div>
        </div>

        <p className="muted">คอนโซลนี้ต้องยืนยันตัวตนก่อนใช้งาน (HARNESS_TOKEN)</p>

        <label className="field">
          <span>token</span>
          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !busy) void submit();
            }}
            placeholder="วาง token ที่ตั้งไว้ใน .env"
          />
        </label>

        {error && <p className="err-msg">{error}</p>}

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void submit()}
          disabled={busy || !token.trim()}
        >
          {busy ? "กำลังตรวจสอบ…" : "เข้าสู่ระบบ"}
        </button>

        <p className="field-hint">
          token จะถูกเก็บเป็น cookie แบบ HttpOnly · ถ้าใช้งานผ่าน tunnel/localhost
          ไม่ต้องเปิดฟีเจอร์นี้ (ไม่ตั้ง <code>HARNESS_TOKEN</code>)
        </p>
      </div>
    </div>
  );
}
