/**
 * ContextMeter — how full the chat's context window is.
 *
 * pi already compacts automatically when the window nears its limit; this shows
 * the same estimate it uses (`contextUsage` from `get_session_stats`) so the
 * operator can see it coming instead of being surprised by a summary.
 *
 * No tokenizer is involved: the number is authoritative, reported by the
 * provider.
 */

import type { SessionStats } from "../lib/chat";

type Props = { stats: SessionStats | null; isCompacting: boolean };

export function ContextMeter({ stats, isCompacting }: Props) {
  const usage = stats?.contextUsage;
  if (isCompacting) {
    return <span className="ctx ctx-busy" title="pi กำลังสรุปบริบทเดิมให้สั้นลง">compacting…</span>;
  }
  if (!usage || !usage.contextWindow) return null;

  const percent = usage.percent ?? null;
  const percentLabel = percent === null ? "…" : percent < 10 ? percent.toFixed(1) : Math.round(percent).toString();
  const tokens = usage.tokens ?? null;
  const tone = percent === null ? "unknown" : percent >= 85 ? "high" : percent >= 60 ? "mid" : "low";

  const title = [
    tokens !== null
      ? `context ${formatTokens(tokens)} / ${formatTokens(usage.contextWindow)} tokens`
      : `context window ${formatTokens(usage.contextWindow)} tokens`,
    percent !== null ? `ใช้ไป ${percentLabel}%` : "ยังไม่มีข้อมูลหลังสรุปบริบท",
    stats?.cost !== undefined ? `ค่าใช้จ่ายสะสม ~$${stats.cost.toFixed(4)}` : null,
    "pi สรุปบริบทอัตโนมัติเมื่อใกล้เต็ม",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <span className={`ctx ctx-${tone}`} title={title}>
      <span className="ctx-bar" aria-hidden>
        <span className="ctx-fill" style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
      </span>
      <span className="ctx-label">{percentLabel}%</span>
    </span>
  );
}

export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${Math.round(tokens / 100) / 10}k`;
  return `${Math.round(tokens / 100_000) / 10}M`;
}
