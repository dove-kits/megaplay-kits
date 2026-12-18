// lib/utils/customExport.ts
// Excel workbook for the admin "Custom Export" page:
//   one file per category (OD / Lab / Scholarship),
//   one sheet per day, and inside each sheet the data grouped session-wise.
// Uses xlsx-js-style (same API as xlsx, plus cell styles) for the yellow
// session headings and bold header rows.
import type { AttendanceRecord } from '../services/attendanceService';
import type { Session } from '../services/sessionService';
import { formatTimeRange, getSessionHoursBreakdown } from '../services/sessionService';

export type ExportCategory = 'od' | 'lab' | 'scholarship';

export const CATEGORY_LABELS: Record<ExportCategory, string> = {
  od: 'OD',
  lab: 'Lab',
  scholarship: 'Scholarship',
};

export interface DayData {
  date: string; // YYYY-MM-DD
  sessions: Session[];
  records: AttendanceRecord[]; // every category for that date
}

export type RowStyle = 'title' | 'session' | 'header';

export interface SheetSpec {
  name: string;
  aoa: (string | number)[][];
  merges: { s: { r: number; c: number }; e: { r: number; c: number } }[];
  cols: { wch: number }[];
  styles: { row: number; style: RowStyle }[];
}

const NCOLS = 6;
const HEAD = ['S.No', 'Name', 'Register Number', 'Department', 'Date', 'Session'];
const COLS = [{ wch: 6 }, { wch: 30 }, { wch: 18 }, { wch: 18 }, { wch: 14 }, { wch: 40 }];

const parseLocal = (d: string) => new Date(`${d}T00:00:00`);

/** "11 Dec 2026" */
export const formatDay = (d: string) =>
  parseLocal(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

/** Sheet tab name, e.g. "11 Dec (Thu)" (Excel allows max 31 chars, no : \ / ? * [ ]) */
export const sheetNameFor = (d: string) => {
  const dt = parseLocal(d);
  const day = dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
  const wd = dt.toLocaleDateString('en-IN', { weekday: 'short' });
  return `${day} (${wd})`.replace(/[:\\/?*[\]]/g, '-').slice(0, 31);
};

/** Every date from `from` to `to` (inclusive), YYYY-MM-DD. */
export const datesBetween = (from: string, to: string, max = 62): string[] => {
  const out: string[] = [];
  const d = parseLocal(from);
  const end = parseLocal(to);
  while (d <= end && out.length < max) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    out.push(`${y}-${m}-${day}`);
    d.setDate(d.getDate() + 1);
  }
  return out;
};

type SessionLike = { sessionNumber: number; name?: string; startTime?: string; endTime?: string; status?: string };

/** Short label used in the Session column, e.g. "Session 5: 8:30 PM" */
const sessionShort = (s: SessionLike) => `Session ${s.sessionNumber}: ${s.name || `Session ${s.sessionNumber}`}`;

/** Heading label, e.g. "Session 5: 8:30 PM • 8:30 PM – 10:30 PM" */
const sessionLabel = (s: SessionLike) => {
  const h = getSessionHoursBreakdown(s);
  const time = h.hasTimes ? ` • ${formatTimeRange(s.startTime, s.endTime)}` : '';
  const cancelled = s.status === 'cancelled' ? ' [cancelled]' : '';
  return `${sessionShort(s)}${time}${cancelled}`;
};

/** Department A→Z (blank last), then name A→Z */
const byDeptThenName = (a: AttendanceRecord, b: AttendanceRecord) => {
  const da = (a.department || '').trim();
  const db = (b.department || '').trim();
  if (!da && db) return 1;
  if (da && !db) return -1;
  return da.localeCompare(db) || (a.studentName || '').localeCompare(b.studentName || '');
};

/** Count of one category per date (for the on-screen preview). */
export const countByDate = (days: DayData[], category: ExportCategory): Record<string, number> => {
  const out: Record<string, number> = {};
  days.forEach((d) => {
    out[d.date] = d.records.filter((r) => r.markedCategory === category).length;
  });
  return out;
};

/**
 * Build the sheets for ONE category (pure: easy to test).
 * One sheet per day: a yellow heading row per session, a bold column-header
 * row, then its students sorted by department, then name.
 */
export const buildCategorySheets = (
  category: ExportCategory,
  days: DayData[]
): SheetSpec[] => {
  const label = CATEGORY_LABELS[category];
  const daySheets: SheetSpec[] = [];

  days.forEach((day) => {
    const records = day.records.filter((r) => r.markedCategory === category);

    // Group by session (sessions of the day first, then any records whose session was deleted)
    const sessionsById = new Map(day.sessions.map((s) => [s.sessionId, s]));
    const groups = new Map<string, { label: string; short: string; order: number; rows: AttendanceRecord[] }>();

    day.sessions.forEach((s) => {
      groups.set(s.sessionId, { label: sessionLabel(s), short: sessionShort(s), order: s.sessionNumber || 0, rows: [] });
    });
    records.forEach((r) => {
      if (!groups.has(r.sessionId)) {
        const s = sessionsById.get(r.sessionId);
        const short = `Session ${r.sessionNumber}${r.sessionName ? `: ${r.sessionName}` : ''}`;
        groups.set(r.sessionId, {
          label: s ? sessionLabel(s) : `${short} [session deleted]`,
          short: s ? sessionShort(s) : short,
          order: r.sessionNumber || 99,
          rows: [],
        });
      }
      groups.get(r.sessionId)!.rows.push(r);
    });

    const ordered = Array.from(groups.values()).sort((a, b) => a.order - b.order);

    const aoa: (string | number)[][] = [
      [`${label} attendance – ${formatDay(day.date)} (${parseLocal(day.date).toLocaleDateString('en-IN', { weekday: 'long' })})`],
      [`${records.length} record${records.length === 1 ? '' : 's'}`],
      [],
    ];
    const merges: SheetSpec['merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: NCOLS - 1 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: NCOLS - 1 } },
    ];
    const styles: SheetSpec['styles'] = [{ row: 0, style: 'title' }];

    if (ordered.length === 0) {
      aoa.push(['No sessions on this day']);
    }

    ordered.forEach((g) => {
      g.rows.sort(byDeptThenName);

      // Session heading (merged across all columns, yellow + bold)
      const headingRow = aoa.length;
      aoa.push([`${g.label} — ${g.rows.length} student${g.rows.length === 1 ? '' : 's'}`]);
      merges.push({ s: { r: headingRow, c: 0 }, e: { r: headingRow, c: NCOLS - 1 } });
      styles.push({ row: headingRow, style: 'session' });

      if (g.rows.length === 0) {
        aoa.push(['No students marked']);
      } else {
        styles.push({ row: aoa.length, style: 'header' });
        aoa.push(HEAD);
        g.rows.forEach((r, i) => {
          aoa.push([
            i + 1,
            r.studentName || '',
            (r.regno || '').toUpperCase(),
            r.department || '—',
            formatDay(r.date || day.date),
            g.short, // same session number + name as the heading
          ]);
        });
      }
      aoa.push([]);
    });

    daySheets.push({ name: sheetNameFor(day.date), aoa, merges, cols: COLS, styles });
  });

  return daySheets;
};

const STYLE: Record<RowStyle, any> = {
  title: { font: { bold: true, sz: 14 } },
  session: {
    font: { bold: true, sz: 12 },
    fill: { patternType: 'solid', fgColor: { rgb: 'FFFF00' } },
    alignment: { vertical: 'center' },
  },
  header: { font: { bold: true } },
};

/** Download one .xlsx for one category. */
export const downloadCategoryWorkbook = async (
  category: ExportCategory,
  days: DayData[],
  fileName: string
): Promise<void> => {
  // xlsx-js-style is CommonJS: depending on the bundler the API is on the module or on .default
  const mod: any = await import('xlsx-js-style');
  const XLSX = mod.utils ? mod : mod.default;
  const wb = XLSX.utils.book_new();

  buildCategorySheets(category, days).forEach((spec) => {
    const ws = XLSX.utils.aoa_to_sheet(spec.aoa);
    ws['!merges'] = spec.merges;
    ws['!cols'] = spec.cols;

    // Style every cell of the row (also the empty ones under a merge,
    // so the yellow fill covers the whole width)
    spec.styles.forEach(({ row, style }) => {
      for (let c = 0; c < NCOLS; c++) {
        const ref = XLSX.utils.encode_cell({ r: row, c });
        if (!ws[ref]) ws[ref] = { t: 's', v: '' };
        ws[ref].s = STYLE[style];
      }
    });
    if (spec.styles.some((s) => s.style === 'session')) {
      ws['!rows'] = spec.styles
        .filter((s) => s.style === 'session')
        .reduce((rows: any[], s) => {
          rows[s.row] = { hpt: 22 };
          return rows;
        }, []);
    }

    XLSX.utils.book_append_sheet(wb, ws, spec.name);
  });

  XLSX.writeFile(wb, `${fileName}.xlsx`);
};
