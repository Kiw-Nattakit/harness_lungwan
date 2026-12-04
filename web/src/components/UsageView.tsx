/**
 * UsageView — what the AI consumed, per day / model / container.
 *
 * The numbers come from the AI proxy, which reads each provider's own `usage`
 * counters on the way back to the pane (docs/USAGE.md). Nothing is estimated
 * from the prompt, and a call whose model has no catalogue price is shown as
 * "no price" instead of $0.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  fetchBalance,
  fetchUsage,
  formatBytes,
  formatMoney,
  formatTokens,
  formatUsd,
  refreshPricing,
  saveBudget,
  toCsv,
  type BalanceReport,
  type UsageModelRow,
  type UsageReport,
  type UsageTotals,
} from "../lib/usage";

const RANGES = [7, 30, 90] as const;

export function UsageView({ onClose }: { onClose: () => void }) {
  const [days, setDays] = useState<number>(30);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [balance, setBalance] = useState<BalanceReport | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [balanceBusy, setBalanceBusy] = useState(false);
  const [dailyDraft, setDailyDraft] = useState("");
  const [monthlyDraft, setMonthlyDraft] = useState("");
  const [savingBudget, setSavingBudget] = useState(false);

  const load = useCallback(async (range: number) => {
    setLoading(true);
    try {
      const next = await fetchUsage(range);
      setReport(next);
      setDailyDraft(next.budget.dailyUsd === null ? "" : String(next.budget.dailyUsd));
      setMonthlyDraft(next.budget.monthlyUsd === null ? "" : String(next.budget.monthlyUsd));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadBalance = useCallback(async (refresh = false) => {
    setBalanceBusy(true);
    try {
      setBalance(await fetchBalance(refresh));
      setBalanceError(null);
    } catch (err) {
      setBalanceError((err as Error).message);
    } finally {
      setBalanceBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(days);
  }, [days, load]);

  useEffect(() => {
    void loadBalance();
  }, [loadBalance]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const updatePricing = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await refreshPricing();
      if (result.ok) {
        setMessage(`อัปเดตราคาแล้ว ${result.models} model`);
        await load(days);
      } else {
        setError(`ดึงราคาไม่สำเร็จ: ${result.error}`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitBudget = async () => {
    setSavingBudget(true);
    setError(null);
    setMessage(null);
    try {
      const toNumber = (value: string): number | null => {
        const trimmed = value.trim();
        if (!trimmed) return null;
        const n = Number(trimmed);
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      await saveBudget({ dailyUsd: toNumber(dailyDraft), monthlyUsd: toNumber(monthlyDraft) });
      setMessage("บันทึกงบแล้ว");
      await load(days);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingBudget(false);
    }
  };

  const exportCsv = () => {
    if (!report) return;
    const blob = new Blob([toCsv(report)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `usage-${report.range.from}_${report.range.to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  /**
   * Bars are drawn by cost when any price is known, otherwise by tokens — a chart
   * of all-zero dollars would look like "free" instead of "no price".
   */
  const chart = useMemo(() => {
    if (!report) return { unit: "usd" as const, max: 0, bars: [] };
    const useUsd = report.days.some((day) => day.usd > 0);
    const max = report.days.reduce(
      (peak, day) => Math.max(peak, useUsd ? day.usd : day.tokens),
      0,
    );
    return { unit: useUsd ? ("usd" as const) : ("tokens" as const), max, bars: report.days };
  }, [report]);

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings us" onClick={(e) => e.stopPropagation()}>
        <header className="settings-head">
          <div>
            <h2>Usage</h2>
            <p className="muted">
              token และค่าใช้จ่ายโดยประมาณ — นับจาก <code>usage</code> ที่ provider ส่งกลับมาผ่าน
              AI proxy
              {report ? ` · ${report.range.timeZone}` : ""}
            </p>
          </div>
          <div className="us-head-actions">
            <select
              className="us-range"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              title="ช่วงเวลาที่แสดง"
            >
              {RANGES.map((range) => (
                <option key={range} value={range}>
                  {range} วัน
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => void updatePricing()}
              disabled={busy}
              title="ดึงราคากลางจาก OpenRouter ใหม่"
            >
              {busy ? "กำลังอัปเดต…" : "↻ ราคา"}
            </button>
            <button type="button" className="btn btn-xs" onClick={exportCsv} disabled={!report}>
              CSV
            </button>
            <button type="button" className="btn btn-icon" onClick={onClose} title="ปิด">
              ✕
            </button>
          </div>
        </header>

        {report && !report.storage.writable && (
          <div className="storage-warn" role="alert">
            <strong>บันทึก log ไม่ได้ — ตัวเลขจะหายเมื่อ restart</strong>
            <span>
              เขียนไฟล์ไม่ได้: <code>{report.storage.path}</code> — {report.storage.error}
            </span>
          </div>
        )}

        <div className="us-body thin-scroll">
          {error && <p className="err-msg">{error}</p>}
          {message && <p className="ok-msg">{message}</p>}
          {!report && loading && <p className="muted">กำลังโหลด…</p>}

          {report && (report.budget.level === "warn" || report.budget.level === "over") && (
            <div className={`us-warn${report.budget.level === "over" ? " us-warn-over" : ""}`}>
              <strong>
                {report.budget.level === "over" ? "เกินงบแล้ว" : "ใกล้ถึงงบที่ตั้งไว้"}
              </strong>
              {report.budget.warnings.map((warning) => (
                <span key={warning}>{warning}</span>
              ))}
              <span>
                วันนี้ {formatUsd(report.budget.todayUsd)}
                {report.budget.dailyUsd !== null ? ` / ${formatUsd(report.budget.dailyUsd)}` : ""} ·
                เดือนนี้ {formatUsd(report.budget.monthUsd)}
                {report.budget.monthlyUsd !== null
                  ? ` / ${formatUsd(report.budget.monthlyUsd)}`
                  : ""}
              </span>
            </div>
          )}

          {report && (
            <>
              <div className="us-cards">
                <Card label="วันนี้" totals={report.totals.today} />
                <Card label="7 วัน" totals={report.totals.last7} />
                <Card label={`${days} วัน`} totals={sumOf(report.days)} />
              </div>

              <section className="us-balance">
                <div className="us-chart-head">
                  <h3>Credit คงเหลือ (จาก provider โดยตรง)</h3>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => void loadBalance(true)}
                    disabled={balanceBusy}
                  >
                    {balanceBusy ? "กำลังตรวจ…" : "↻ ตรวจยอด"}
                  </button>
                </div>

                {balanceError && <p className="err-msg">{balanceError}</p>}

                {balance?.entries.map((entry) => (
                  <div className="us-balance-row" key={entry.provider}>
                    <span className="us-balance-name">{entry.label}</span>
                    {entry.error ? (
                      <span className="us-err">{entry.error}</span>
                    ) : (
                      <span className="us-balance-amount">
                        {entry.remaining === null ? "ไม่มียอดค้าง" : formatMoney(entry.remaining, entry.currency)}
                        <em>คงเหลือ</em>
                      </span>
                    )}
                    {entry.used !== null && (
                      <span className="us-balance-sub">
                        ใช้ไป {formatMoney(entry.used, entry.currency)}
                        {entry.limit !== null
                          ? ` / ${formatMoney(entry.limit, entry.currency)}`
                          : ""}
                      </span>
                    )}
                    {entry.freeTier && <span className="prov-tag">free tier</span>}
                  </div>
                ))}

                {balance && balance.entries.length === 0 && (
                  <p className="muted">
                    ยังไม่มี provider ที่รายงานยอดคงเหลือ (รองรับ OpenRouter และ DeepSeek)
                  </p>
                )}

                {balance?.unsupported.length ? (
                  <p className="us-foot">
                    {balance.unsupported.map((item) => item.label).join(", ")} ไม่มี API
                    ยอดคงเหลือ — ใช้ยอดประมาณการจาก token แทน
                    {balance.checkedAt
                      ? ` · ตรวจเมื่อ ${new Date(balance.checkedAt).toLocaleTimeString("th-TH")}`
                      : ""}
                  </p>
                ) : null}
              </section>

              <section className="us-chart-block">
                <div className="us-chart-head">
                  <h3>{chart.unit === "usd" ? "ค่าใช้จ่ายต่อวัน (USD)" : "token ต่อวัน"}</h3>
                  <span className="muted">
                    {report.range.from} → {report.range.to}
                  </span>
                </div>
                <div className="us-chart">
                  {chart.bars.map((day) => {
                    const value = chart.unit === "usd" ? day.usd : day.tokens;
                    const height = chart.max > 0 ? Math.max(1, (value / chart.max) * 100) : 0;
                    return (
                      <div
                        key={day.key}
                        className={`us-bar${day.requests === 0 ? " us-bar-empty" : ""}`}
                        style={{ height: `${height}%` }}
                        title={`${day.key}\n${day.requests} req · ${formatTokens(day.tokens)} tok\n${formatUsd(day.usd)}`}
                      />
                    );
                  })}
                </div>
              </section>

              <section className="us-budget">
                <div className="us-chart-head">
                  <h3>งบการใช้จ่าย (USD)</h3>
                  <span className="muted">นับเฉพาะรายการที่รู้ราคา</span>
                </div>
                <div className="us-budget-form">
                  <label className="field">
                    <span>ต่อวัน</span>
                    <input
                      type="number"
                      min={0}
                      step="0.5"
                      value={dailyDraft}
                      onChange={(e) => setDailyDraft(e.target.value)}
                      placeholder="ไม่จำกัด"
                    />
                  </label>
                  <label className="field">
                    <span>ต่อเดือน</span>
                    <input
                      type="number"
                      min={0}
                      step="5"
                      value={monthlyDraft}
                      onChange={(e) => setMonthlyDraft(e.target.value)}
                      placeholder="ไม่จำกัด"
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => void submitBudget()}
                    disabled={savingBudget}
                  >
                    {savingBudget ? "กำลังบันทึก…" : "บันทึกงบ"}
                  </button>
                </div>

                {report.budget.dailyPct !== null && (
                  <BudgetBar
                    label="วันนี้"
                    pct={report.budget.dailyPct}
                    used={report.budget.todayUsd}
                    limit={report.budget.dailyUsd ?? 0}
                  />
                )}
                {report.budget.monthlyPct !== null && (
                  <BudgetBar
                    label="เดือนนี้"
                    pct={report.budget.monthlyPct}
                    used={report.budget.monthUsd}
                    limit={report.budget.monthlyUsd ?? 0}
                  />
                )}
              </section>

              <div className="us-tables">
                <Table
                  title="ตาม model"
                  rows={report.byModel.map((row) => ({
                    key: `${row.provider}/${row.model}`,
                    label: row.model,
                    sub: row.provider,
                    row,
                  }))}
                />
                <Table
                  title="ตาม container"
                  rows={report.byTarget.map((row) => ({
                    key: row.key,
                    label: row.key || "(unknown)",
                    sub: `${row.requests} req`,
                    row,
                  }))}
                />
              </div>

              {report.unpriced.length > 0 && (
                <div className="us-warn">
                  <strong>ยังไม่มีราคาสำหรับ {report.unpriced.length} model</strong>
                  <span>
                    token ถูกนับแล้ว แต่คิดเป็นเงินไม่ได้:{" "}
                    {report.unpriced
                      .slice(0, 6)
                      .map((item) => item.model)
                      .join(", ")}
                    {report.unpriced.length > 6 ? " …" : ""}
                  </span>
                  <span>
                    กด “↻ ราคา” เพื่อดึงแคตตาล็อกใหม่ · ถ้า provider ยังไม่อยู่ในแคตตาล็อก
                    จะเห็นแต่จำนวน token (ใส่ราคาเองได้ผ่าน <code>cost</code> ต่อ model ใน API)
                  </span>
                </div>
              )}

              <p className="us-foot">
                {report.entries} รายการในช่วงเก็บรักษา ·{" "}
                {report.storage.writable ? formatBytes(report.storage.bytes) : "ยังไม่บันทึก"} · ราคา:{" "}
                {report.pricing.models > 0
                  ? `${report.pricing.models} model จาก ${hostOf(report.pricing.source)}` +
                    (report.pricing.fetchedAt
                      ? ` (${new Date(report.pricing.fetchedAt).toLocaleString("th-TH")})`
                      : "")
                  : "ยังไม่มีแคตตาล็อก"}
                {report.malformed > 0 ? ` · ข้ามบรรทัดเสีย ${report.malformed}` : ""}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function BudgetBar({
  label,
  pct,
  used,
  limit,
}: {
  label: string;
  pct: number;
  used: number;
  limit: number;
}) {
  const width = Math.max(2, Math.min(100, pct));
  const level = pct >= 100 ? "over" : pct >= 80 ? "warn" : "ok";
  return (
    <div className="us-budget-bar">
      <div className="us-budget-label">
        <span>{label}</span>
        <span>
          {formatUsd(used)} / {formatUsd(limit)} · {pct}%
        </span>
      </div>
      <div className="us-budget-track">
        <div className={`us-budget-fill us-budget-${level}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function Card({ label, totals }: { label: string; totals: UsageTotals }) {
  return (
    <div className="us-card">
      <h3>{label}</h3>
      <div className="us-big">{formatUsd(totals.usd)}</div>
      <div className="us-sub">
        {formatTokens(totals.tokens)} token · {totals.requests} req
        {totals.errors > 0 ? ` · ${totals.errors} error` : ""}
      </div>
      <div className="us-sub us-io">
        ↑ {formatTokens(totals.input)} in
        {totals.cacheRead > 0 ? ` (${formatTokens(totals.cacheRead)} cache)` : ""} · ↓{" "}
        {formatTokens(totals.output)} out
      </div>
      {totals.unpricedRequests > 0 && (
        <div className="us-sub us-unpriced">{totals.unpricedRequests} req ไม่มีราคา</div>
      )}
    </div>
  );
}

function Table({
  title,
  rows,
}: {
  title: string;
  rows: { key: string; label: string; sub: string; row: UsageModelRow }[];
}) {
  return (
    <section className="us-table-block">
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="muted">ยังไม่มีข้อมูล</p>
      ) : (
        <table className="us-table">
          <thead>
            <tr>
              <th>{title === "ตาม model" ? "model" : "container"}</th>
              <th>req</th>
              <th>token</th>
              <th>USD</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 12).map(({ key, label, sub, row }) => (
              <tr key={key}>
                <td>
                  <div className="us-name">{label}</div>
                  <div className="us-name-sub">{sub}</div>
                </td>
                <td className="us-num">
                  {row.requests}
                  {row.errors > 0 && <span className="us-err"> ({row.errors})</span>}
                </td>
                <td className="us-num">{formatTokens(row.tokens)}</td>
                <td className="us-num">
                  {row.usd > 0 || row.unpricedRequests === 0 ? formatUsd(row.usd) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Sum the requested range from its day buckets. */
function sumOf(days: UsageTotals[]): UsageTotals {
  const total: UsageTotals = {
    key: "range",
    requests: 0,
    errors: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    tokens: 0,
    usd: 0,
    unpricedRequests: 0,
  };
  for (const day of days) {
    total.requests += day.requests;
    total.errors += day.errors;
    total.input += day.input;
    total.output += day.output;
    total.cacheRead += day.cacheRead;
    total.cacheWrite += day.cacheWrite;
    total.tokens += day.tokens;
    total.usd += day.usd;
    total.unpricedRequests += day.unpricedRequests;
  }
  return total;
}

function hostOf(source: string): string {
  try {
    return new URL(source).host;
  } catch {
    return source || "—";
  }
}
