// The ripple: which dates a change would move, and by how much, before it is saved. The browser runs the same engine
// as the Worker on a copy of the schedule with the change applied (nothing is sent until Save).
import { computePlan, diffPlans } from './engine.js';
import { applyOps, baseModel, fmt, html, state, taskById, wd } from './core.js';

/** The plan with these ops applied, and what moved compared with `against` (default: the saved plan). */
export function preview(ops, against = state.plan) {
  const plan = computePlan(applyOps(baseModel(), ops));
  const moves = diffPlans(against, plan, state.cal).filter((m) => m.field === 'final' || m.field === 'range_end');
  return { plan, moves };
}

/** A calm list of what moves: "Color palette · Final Jan 12 → Jan 14 · 2 working days later". */
export function rippleMarkup(moves, { title = 'What moves if you save' } = {}) {
  const finals = moves.filter((m) => m.field === 'final');
  if (!finals.length) return html`<div class="ripple none" role="status"><b>${title}</b><p>No dates move.</p></div>`;
  const later = finals.filter((m) => m.days > 0).length;
  const earlier = finals.filter((m) => m.days < 0).length;
  return html`<div class="ripple" role="status"><b>${title}</b>
<p class="muted">${finals.length} ${finals.length === 1 ? 'final date moves' : 'final dates move'}${later ? ` · ${later} later` : ''}${earlier ? ` · ${earlier} earlier` : ''}.</p>
<ul>${finals.sort((a, b) => Math.abs(b.days || 0) - Math.abs(a.days || 0)).map((m) => {
    const t = taskById(m.id);
    const dir = m.days == null ? '' : m.days > 0 ? 'later' : 'earlier';
    return html`<li><span class="r-name">${t ? t.name : m.id}</span><span class="r-dates">${fmt(m.from)} → ${m.to ? fmt(m.to) : 'can’t be scheduled'}</span>${m.days != null ? html`<span class="delta ${dir}">${m.days > 0 ? '+' : '−'}${wd(m.days)}</span>` : ''}</li>`;
  })}</ul></div>`;
}

/** After a save: "Saved. 3 final dates moved." */
export function movedText(moves) {
  const n = (moves || []).filter((m) => m.field === 'final').length;
  return n ? `Saved and recalculated. ${n} final ${n === 1 ? 'date' : 'dates'} moved (see History).` : 'Saved and recalculated. No dates moved.';
}
