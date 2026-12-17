import { DecimalPipe } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { forkJoin } from 'rxjs';
import { BatchService, CourseService, EnrolmentService, StudentService } from '../../core/api.services';
import { toApiError } from '../../core/api-error';
import { BATCH_MODES, Batch, BatchMode, Course, ENROLMENT_STATUSES, Enrolment, EnrolmentStatus, Student } from '../../core/models';
import { LoadState, PageHeader } from '../../shared/page-bits';

/* Categorical slots, fixed order (validated default palette: adjacent pairs pass CVD checks). */
const SLOT = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];
const STATUS_COLOR: Record<EnrolmentStatus, string> = {
  ENROLLED: SLOT[0], WAITLISTED: SLOT[1], COMPLETED: SLOT[2], WITHDRAWN: SLOT[3],
};
const MODE_COLOR: Record<BatchMode, string> = { CLASSROOM: SLOT[0], ONLINE: SLOT[1], HYBRID: SLOT[2] };
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = 86_400_000;

interface Tip { x: number; y: number; title: string; lines: string[] }

interface Insights {
  kpis: { label: string; value: string; sub: string }[];
  byCourse: { code: string; title: string; total: number; segs: { status: EnrolmentStatus; n: number; pct: number }[] }[];
  courseMax: number;
  revenue: { code: string; title: string; seats: number; fee: number; amount: number; pct: number }[];
  occupancy: { code: string; status: string; occupied: number; capacity: number; pct: number; waitlisted: number }[];
  attendance: { code: string; avg: number; n: number; pct: number }[];
  months: { key: string; label: string; n: number; pct: number }[];
  monthTicks: number[];
  gantt: { code: string; course: string; mode: BatchMode; status: string; start: string; end: string; left: number; width: number }[];
  ganttTicks: { label: string; left: number }[];
  todayLeft: number | null;
  extra: Extra;
}

/* ---- New chart types (SVG geometry precomputed in a 520-wide viewBox) ---- */
interface Extra {
  donut: { mode: BatchMode; n: number; pct: number; path: string; lx: number; ly: number }[];
  donutTotal: number;
  line: { pts: { x: number; y: number; date: string; n: number; added: number }[]; path: string; area: string;
          yTicks: { y: number; v: number }[]; xTicks: { x: number; label: string }[] };
  bubbles: { code: string; title: string; x: number; y: number; r: number; lx: number; ly: number; anchor: string; fee: number; hours: number; seats: number; active: boolean }[];
  bubbleX: { x: number; v: number }[];
  bubbleY: { y: number; v: number }[];
  heat: { trainers: { name: string; cells: { n: number; color: string; ink: string; batches: string[] }[] }[]; months: string[]; max: number };
  hist: { label: string; n: number; pct: number }[];
  histTicks: number[];
}

export const VB = { w: 720, h: 250, l: 44, r: 16, t: 16, b: 30 };
export const BUBBLE_H = 300;
const RAMP = ['#cce3fd', '#84b9f3', '#338ced', '#1b64be', '#0e3d7e'];

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function arc(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const pt = (r: number, a: number) => `${(cx + r * Math.sin(a)).toFixed(2)} ${(cy - r * Math.cos(a)).toFixed(2)}`;
  const big = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${pt(r1, a0)} A ${r1} ${r1} 0 ${big} 1 ${pt(r1, a1)} L ${pt(r0, a1)} A ${r0} ${r0} 0 ${big} 0 ${pt(r0, a0)} Z`;
}

function buildExtra(courses: Course[], batches: Batch[], enrolments: Enrolment[]): Extra {
  const paying = (e: Enrolment) => e.status === 'ENROLLED' || e.status === 'COMPLETED';
  const batchById = new Map(batches.map(b => [b.batchId, b]));

  // Donut: batches by delivery mode
  const donutTotal = batches.length || 1;
  let a = 0;
  const donut = BATCH_MODES.map(mode => {
    const n = batches.filter(b => b.mode === mode).length;
    const a0 = a, a1 = a + (n / donutTotal) * Math.PI * 2;
    a = a1;
    const mid = (a0 + a1) / 2;
    const full = n === donutTotal;
    return {
      mode, n, pct: (n / donutTotal) * 100,
      path: n === 0 ? '' : full ? arc(100, 100, 52, 86, 0, Math.PI * 2 - 0.0001) : arc(100, 100, 52, 86, a0, a1),
      lx: 100 + 69 * Math.sin(mid), ly: 100 - 69 * Math.cos(mid),
    };
  });

  // Line: cumulative enrolments over time
  const W = VB.w - VB.l - VB.r, H = VB.h - VB.t - VB.b;
  const byDay = new Map<string, number>();
  [...enrolments].map(e => e.enrolmentDate.slice(0, 10)).sort().forEach(d => byDay.set(d, (byDay.get(d) ?? 0) + 1));
  const days = [...byDay.keys()];
  const t = (d: string) => new Date(d + 'T00:00:00').getTime();
  const t0 = days.length ? t(days[0]) : 0, t1 = days.length ? t(days[days.length - 1]) : 1;
  const yMax = niceMax(enrolments.length);
  let cum = 0;
  const pts = days.map(d => {
    cum += byDay.get(d)!;
    return { x: VB.l + ((t(d) - t0) / Math.max(1, t1 - t0)) * W, y: VB.t + H - (cum / yMax) * H, date: d, n: cum, added: byDay.get(d)! };
  });
  const path = pts.map((p, i) => `${i ? 'L' : 'M'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const area = pts.length ? `${path} L ${pts[pts.length - 1].x.toFixed(1)} ${VB.t + H} L ${pts[0].x.toFixed(1)} ${VB.t + H} Z` : '';
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(f => ({ y: VB.t + H - f * H, v: Math.round(f * yMax) }));
  const xTicks: { x: number; label: string }[] = [];
  if (days.length) {
    const s = new Date(t0);
    for (let d = new Date(s.getFullYear(), s.getMonth() + 1, 1); d.getTime() <= t1; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      xTicks.push({ x: VB.l + ((d.getTime() - t0) / Math.max(1, t1 - t0)) * W, label: `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}` });
    }
  }

  // Bubble: course fee vs duration, size = paying seats
  const hMax = niceMax(Math.max(...courses.map(c => c.durationHours), 1));
  const fMax = niceMax(Math.max(...courses.map(c => Number(c.fee)), 1));
  const BH = BUBBLE_H - VB.t - VB.b;
  const bubbles = courses.map(c => {
    const seats = enrolments.filter(e => paying(e) && batchById.get(e.batchId)?.courseId === c.courseId).length;
    return {
      code: c.courseCode, title: c.title, fee: Number(c.fee), hours: c.durationHours, seats, active: c.active,
      x: VB.l + (c.durationHours / hMax) * W, y: VB.t + BH - (Number(c.fee) / fMax) * BH, r: 6 + Math.sqrt(seats) * 4,
      lx: 0, ly: 0, anchor: 'start',
    };
  }).sort((a, b) => b.r - a.r);
  // Label placement: try right, left, above, below; skip spots that hit another label or bubble.
  const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const hits = (b: { x0: number; y0: number; x1: number; y1: number }) =>
    boxes.some(o => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0) ||
    bubbles.some(o => o.x + o.r > b.x0 && o.x - o.r < b.x1 && o.y + o.r > b.y0 && o.y - o.r < b.y1);
  for (const b of bubbles) {
    const w = b.code.length * 7 + 4, h = 13;
    const opts = [
      { lx: b.x + b.r + 4, ly: b.y + 4, anchor: 'start', box: { x0: b.x + b.r + 4, y0: b.y - 7, x1: b.x + b.r + 4 + w, y1: b.y + 6 } },
      { lx: b.x - b.r - 4, ly: b.y + 4, anchor: 'end', box: { x0: b.x - b.r - 4 - w, y0: b.y - 7, x1: b.x - b.r - 4, y1: b.y + 6 } },
      { lx: b.x, ly: b.y - b.r - 5, anchor: 'middle', box: { x0: b.x - w / 2, y0: b.y - b.r - 5 - h, x1: b.x + w / 2, y1: b.y - b.r - 5 } },
      { lx: b.x, ly: b.y + b.r + 14, anchor: 'middle', box: { x0: b.x - w / 2, y0: b.y + b.r + 2, x1: b.x + w / 2, y1: b.y + b.r + 2 + h } },
    ];
    const pick = opts.find(o => !hits(o.box)) ?? opts[0];
    b.lx = pick.lx; b.ly = pick.ly; b.anchor = pick.anchor; boxes.push(pick.box);
  }
  const bubbleX = [0, 0.25, 0.5, 0.75, 1].map(f => ({ x: VB.l + f * W, v: Math.round(f * hMax) }));
  const bubbleY = [0, 0.25, 0.5, 0.75, 1].map(f => ({ y: VB.t + BH - f * BH, v: Math.round(f * fMax) }));

  // Heatmap: trainer x month, number of (non-cancelled) batches running
  const live = batches.filter(b => b.status !== 'CANCELLED');
  const monthKeys: { y: number; m: number }[] = [];
  if (live.length) {
    const s = new Date(Math.min(...live.map(b => t(b.startDate))));
    const e = new Date(Math.max(...live.map(b => t(b.endDate))));
    for (let d = new Date(s.getFullYear(), s.getMonth(), 1); d <= e; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      monthKeys.push({ y: d.getFullYear(), m: d.getMonth() });
    }
  }
  const names = [...new Set(live.map(b => b.trainerName))].sort();
  let heatMax = 1;
  const rows = names.map(name => ({
    name,
    cells: monthKeys.map(({ y, m }) => {
      const ms = new Date(y, m, 1).getTime(), me = new Date(y, m + 1, 1).getTime() - 1;
      const bs = live.filter(b => b.trainerName === name && t(b.startDate) <= me && t(b.endDate) >= ms).map(b => b.batchCode);
      heatMax = Math.max(heatMax, bs.length);
      return { n: bs.length, color: '', ink: '', batches: bs };
    }),
  }));
  rows.forEach(r => r.cells.forEach(c => {
    if (c.n === 0) { c.color = '#f3f5f8'; c.ink = '#9aa3ae'; return; }
    const i = Math.min(RAMP.length - 1, Math.round(((c.n - 1) / Math.max(1, heatMax - 1)) * (RAMP.length - 1)));
    c.color = RAMP[heatMax === 1 ? 2 : i]; c.ink = (heatMax === 1 ? 2 : i) >= 2 ? '#ffffff' : '#191919';
  }));
  const heat = { trainers: rows, months: monthKeys.map(k => `${MONTHS[k.m]} ${String(k.y).slice(2)}`), max: heatMax };

  // Histogram: attendance distribution of recorded seats
  const att = enrolments.filter(e => paying(e) && (e.attendancePercentage ?? 0) > 0).map(e => Number(e.attendancePercentage));
  const edges = [0, 60, 70, 80, 90, 100.0001];
  const hist = edges.slice(0, -1).map((lo, i) => ({
    label: i === 0 ? '< 60%' : `${lo}–${i === edges.length - 2 ? 100 : edges[i + 1]}%`,
    n: att.filter(v => v >= lo && v < edges[i + 1]).length, pct: 0,
  }));
  const histMax = Math.max(1, ...hist.map(h => h.n));
  hist.forEach(h => (h.pct = (h.n / histMax) * 100));
  const histTicks = Array.from({ length: histMax + 1 }, (_, i) => i).filter(i => histMax <= 6 || i % 2 === 0);

  return { donut, donutTotal: batches.length, line: { pts, path, area, yTicks, xTicks }, bubbles, bubbleX, bubbleY, heat, hist, histTicks };
}

@Component({
  selector: 'app-insights',
  imports: [PageHeader, LoadState, DecimalPipe],
  templateUrl: './insights.html',
  styleUrl: './insights.css',
})
export class InsightsPage implements OnInit {
  private readonly courses = inject(CourseService);
  private readonly batches = inject(BatchService);
  private readonly enrolments = inject(EnrolmentService);
  private readonly students = inject(StudentService);

  readonly data = signal<Insights | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly tip = signal<Tip | null>(null);
  readonly tables = signal<Record<string, boolean>>({});

  readonly statuses = ENROLMENT_STATUSES;
  readonly modes = BATCH_MODES;
  readonly statusColor = STATUS_COLOR;
  readonly modeColor = MODE_COLOR;
  readonly label = label;

  ngOnInit() {
    forkJoin({
      courses: this.courses.list(),
      batches: this.batches.list(),
      enrolments: this.enrolments.list(),
      students: this.students.list(),
    }).subscribe({
      next: r => { this.data.set(this.build(r.courses, r.batches, r.enrolments, r.students)); this.loading.set(false); },
      error: e => { this.error.set(toApiError(e).message); this.loading.set(false); },
    });
  }

  toggleTable(key: string) { this.tables.update(t => ({ ...t, [key]: !t[key] })); }

  show(ev: MouseEvent, title: string, ...lines: string[]) {
    this.tip.set({ x: ev.clientX + 14, y: ev.clientY + 14, title, lines });
  }
  hide() { this.tip.set(null); this.hoverPt.set(null); }

  readonly vb = VB;
  readonly bubbleH = BUBBLE_H;
  readonly hoverPt = signal<number | null>(null);

  /** Crosshair: snap to the nearest point on the cumulative line. */
  lineMove(ev: MouseEvent, svg: Element, pts: Extra['line']['pts']) {
    if (!pts.length) return;
    const r = svg.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * VB.w;
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p.x - x) < Math.abs(pts[best].x - x)) best = i; });
    this.hoverPt.set(best);
    const p = pts[best];
    this.show(ev, p.date, `${p.n} enrolments in total`, `+${p.added} that day`);
  }

  countOf(segs: { status: EnrolmentStatus; n: number }[], s: EnrolmentStatus) {
    return segs.find(x => x.status === s)?.n ?? 0;
  }

  inr(n: number) { return '₹' + Math.round(n).toLocaleString('en-IN'); }

  private build(courses: Course[], batches: Batch[], enrolments: Enrolment[], students: Student[]): Insights {
    const batchById = new Map(batches.map(b => [b.batchId, b]));
    const courseOf = (e: Enrolment) => batchById.get(e.batchId)?.courseId;

    // 1. Enrolments by course, stacked by status
    const byCourse = courses.map(c => {
      const mine = enrolments.filter(e => courseOf(e) === c.courseId);
      const segs = ENROLMENT_STATUSES.map(status => ({ status, n: mine.filter(e => e.status === status).length, pct: 0 }))
        .filter(s => s.n > 0);
      return { code: c.courseCode, title: c.title, total: mine.length, segs };
    }).sort((a, b) => b.total - a.total);
    const courseMax = Math.max(1, ...byCourse.map(c => c.total));
    byCourse.forEach(c => c.segs.forEach(s => (s.pct = (s.n / courseMax) * 100)));

    // 2. Fee revenue per course (paying seats = enrolled + completed)
    const paying = (e: Enrolment) => e.status === 'ENROLLED' || e.status === 'COMPLETED';
    const revenueRows = courses.map(c => {
      const seats = enrolments.filter(e => paying(e) && courseOf(e) === c.courseId).length;
      return { code: c.courseCode, title: c.title, seats, fee: Number(c.fee), amount: seats * Number(c.fee), pct: 0 };
    }).sort((a, b) => b.amount - a.amount);
    const revMax = Math.max(1, ...revenueRows.map(r => r.amount));
    revenueRows.forEach(r => (r.pct = (r.amount / revMax) * 100));

    // 3. Seat occupancy per batch (cancelled batches excluded)
    const occupancy = batches.filter(b => b.status !== 'CANCELLED').map(b => ({
      code: b.batchCode, status: label(b.status), occupied: b.seats.occupied, capacity: b.capacity,
      pct: Math.min(100, (b.seats.occupied / b.capacity) * 100), waitlisted: b.seats.waitlisted,
    })).sort((a, b) => b.pct - a.pct);

    // 4. Average attendance per batch (only seats with recorded attendance)
    const attendance = batches.map(b => {
      const rec = enrolments.filter(e => e.batchId === b.batchId && paying(e) && (e.attendancePercentage ?? 0) > 0);
      const avg = rec.length ? rec.reduce((s, e) => s + Number(e.attendancePercentage), 0) / rec.length : 0;
      return { code: b.batchCode, avg, n: rec.length, pct: avg };
    }).filter(a => a.n > 0).sort((a, b) => b.avg - a.avg);

    // 5. Student registrations per month (gaps filled with zero)
    const keys = students.map(s => s.registrationDate.slice(0, 7)).sort();
    const months: Insights['months'] = [];
    if (keys.length) {
      let [y, m] = keys[0].split('-').map(Number);
      const last = keys[keys.length - 1];
      for (;;) {
        const key = `${y}-${String(m).padStart(2, '0')}`;
        months.push({ key, label: `${MONTHS[m - 1]} ${String(y).slice(2)}`, n: keys.filter(k => k === key).length, pct: 0 });
        if (key >= last) break;
        m++; if (m > 12) { m = 1; y++; }
      }
    }
    const monthMax = Math.max(1, ...months.map(x => x.n));
    months.forEach(x => (x.pct = (x.n / monthMax) * 100));
    const monthTicks = Array.from({ length: monthMax + 1 }, (_, i) => i).filter(i => monthMax <= 6 || i % 2 === 0);

    // 6. Batch schedule (Gantt)
    const t = (d: string) => new Date(d + 'T00:00:00').getTime();
    const sorted = [...batches].sort((a, b) => t(a.startDate) - t(b.startDate));
    const lo0 = Math.min(...sorted.map(b => t(b.startDate)));
    const hi0 = Math.max(...sorted.map(b => t(b.endDate)));
    const lo = new Date(new Date(lo0).getFullYear(), new Date(lo0).getMonth(), 1).getTime();
    const hiD = new Date(hi0);
    const hi = new Date(hiD.getFullYear(), hiD.getMonth() + 1, 1).getTime();
    const pos = (ms: number) => ((ms - lo) / (hi - lo)) * 100;
    const gantt = sorted.map(b => ({
      code: b.batchCode, course: b.courseTitle, mode: b.mode, status: label(b.status),
      start: b.startDate, end: b.endDate,
      left: pos(t(b.startDate)), width: Math.max(0.8, pos(t(b.endDate) + DAY) - pos(t(b.startDate))),
    }));
    const ganttTicks: Insights['ganttTicks'] = [];
    for (let d = new Date(lo); d.getTime() < hi; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      ganttTicks.push({ label: `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`, left: pos(d.getTime()) });
    }
    const now = Date.now();
    const todayLeft = now >= lo && now <= hi ? pos(now) : null;

    // KPIs
    const active = batches.filter(b => b.status !== 'CANCELLED');
    const cap = active.reduce((s, b) => s + b.capacity, 0);
    const occ = active.reduce((s, b) => s + b.seats.occupied, 0);
    const attAll = enrolments.filter(e => paying(e) && (e.attendancePercentage ?? 0) > 0);
    const attAvg = attAll.length ? attAll.reduce((s, e) => s + Number(e.attendancePercentage), 0) / attAll.length : 0;
    const totalRev = revenueRows.reduce((s, r) => s + r.amount, 0);
    const kpis = [
      { label: 'Fee revenue', value: this.inr(totalRev), sub: `${revenueRows.reduce((s, r) => s + r.seats, 0)} paying seats` },
      { label: 'Seat occupancy', value: `${cap ? Math.round((occ / cap) * 100) : 0}%`, sub: `${occ} of ${cap} seats, excl. cancelled` },
      { label: 'Avg attendance', value: `${attAvg.toFixed(1)}%`, sub: `across ${attAll.length} recorded seats` },
      { label: 'Total enrolments', value: String(enrolments.length), sub: `${students.length} students · ${batches.length} batches` },
    ];

    return { extra: buildExtra(courses, batches, enrolments), kpis, byCourse, courseMax, revenue: revenueRows, occupancy, attendance, months, monthTicks, gantt, ganttTicks, todayLeft };
  }
}
