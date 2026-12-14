// lib/services/studentReportService.ts
//
// Data for the admin "Export Students" page.
// Hours follow exactly the same rules as the attendance pages:
//  - hours come from each session's start/end time (no time set = 0 hrs)
//  - after NON_ACADEMIC_START (or any time on a non-academic day) = non-academic
//  - cancelled and future sessions are ignored
//  - today's sessions only count once the student is marked (not absent yet)
//  - overall % = present hours / hours held, non-academic % = non-academic hours / 40
import { getAllStudents, Student } from './studentService';
import { getAllAttendance, AttendanceRecord } from './attendanceService';
import {
  getAllSessions,
  getSessionsSummaryWithTimes,
  getSessionHoursBreakdown,
  getLocalDateString,
  NON_ACADEMIC_TARGET_HOURS,
  Session,
  NonAcademicDaysMap,
} from './sessionService';
import { getBaseCommittees } from './committeeService';

/** Which marked categories count as Present (same as the attendance pages). */
export const COUNTED_CATEGORIES = ['od', 'scholarship', 'lab'];

export interface ReportData {
  students: Student[];
  sessions: Session[];
  nonAcademicDays: NonAcademicDaysMap;
  attendance: AttendanceRecord[];
  committeeNames: Record<string, string>;
  loadedAt: Date;
}

export interface StudentReportRow {
  regno: string;
  name: string;
  committeeKey: string;
  committee: string;
  department: string;
  category: 'normal' | 'scholarship';
  presentHours: number;
  nonAcademicHours: number;
  heldHours: number;
  overallPct: number;
  nonAcademicPct: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const prettyKey = (key: string) =>
  key ? key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' ') : 'Unknown';

/**
 * Load everything needed for the report. EXPENSIVE: reads every attendance
 * record of the year (1 read each) + every student + every session.
 * Call it only when the admin clicks "Load data", then filter in memory.
 */
export const loadReportData = async (year: string): Promise<ReportData> => {
  const [students, sessions, summary, attendance, committees] = await Promise.all([
    getAllStudents(year),
    getAllSessions(year, true),
    getSessionsSummaryWithTimes(year, true),
    getAllAttendance(year),
    getBaseCommittees().catch(() => []),
  ]);

  const committeeNames: Record<string, string> = {};
  (Array.isArray(committees) ? committees : []).forEach((c: any) => {
    if (c?.key) committeeNames[c.key] = c.name || prettyKey(c.key);
  });

  return {
    students: students.filter((s) => s.status === 'approved'),
    sessions,
    nonAcademicDays: summary.nonAcademicDays || {},
    attendance,
    committeeNames,
    loadedAt: new Date(),
  };
};

/**
 * Hours for every student, optionally limited to sessions between `from` and `to`
 * (YYYY-MM-DD, inclusive). Pure function: no reads.
 */
export const computeReportRows = (
  data: Pick<ReportData, 'students' | 'sessions' | 'nonAcademicDays' | 'attendance' | 'committeeNames'>,
  options: { from?: string; to?: string; today?: string } = {}
): StudentReportRow[] => {
  const today = options.today || getLocalDateString();

  // Sessions that count, with their hours
  const valid = new Map<string, { date: string; total: number; nonAcademic: number }>();
  let pastHeldHours = 0; // every student had these sessions (present or absent)

  data.sessions.forEach((s) => {
    if (s.status === 'cancelled' || !s.date || s.date > today) return;
    if (options.from && s.date < options.from) return;
    if (options.to && s.date > options.to) return;

    const h = getSessionHoursBreakdown(s, data.nonAcademicDays[s.date] === true);
    valid.set(s.sessionId, { date: s.date, total: h.total, nonAcademic: h.nonAcademic });
    if (s.date < today) pastHeldHours += h.total;
  });

  // Present hours per student (each session counted once)
  const perStudent = new Map<string, { present: number; nonAcademic: number; todayPresent: number }>();
  const seen = new Set<string>();

  data.attendance.forEach((r) => {
    if (!COUNTED_CATEGORIES.includes(r.markedCategory)) return;
    const s = valid.get(r.sessionId);
    if (!s) return;

    const regno = (r.regno || '').toUpperCase();
    const key = `${regno}|${r.sessionId}`;
    if (seen.has(key)) return;
    seen.add(key);

    const acc = perStudent.get(regno) || { present: 0, nonAcademic: 0, todayPresent: 0 };
    acc.present += s.total;
    acc.nonAcademic += s.nonAcademic;
    if (s.date === today) acc.todayPresent += s.total;
    perStudent.set(regno, acc);
  });

  return data.students.map((st) => {
    const regno = (st.regno || '').toUpperCase();
    const acc = perStudent.get(regno) || { present: 0, nonAcademic: 0, todayPresent: 0 };
    const held = pastHeldHours + acc.todayPresent;
    const committeeKey = st.committee || '';

    return {
      regno,
      name: st.name || '',
      committeeKey,
      committee: data.committeeNames[committeeKey] || prettyKey(committeeKey),
      department: st.department || '',
      category: st.category === 'scholarship' ? 'scholarship' : 'normal',
      presentHours: round2(acc.present),
      nonAcademicHours: round2(acc.nonAcademic),
      heldHours: round2(held),
      overallPct: held > 0 ? round2((acc.present / held) * 100) : 0,
      nonAcademicPct: Math.min(100, round2((acc.nonAcademic / NON_ACADEMIC_TARGET_HOURS) * 100)),
    };
  });
};

// ---------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------

export type ReportMetric = 'nonAcademicHours' | 'presentHours' | 'nonAcademicPct' | 'overallPct';
export type ReportOperator = 'gte' | 'lt';

export const METRIC_LABELS: Record<ReportMetric, { label: string; unit: string }> = {
  nonAcademicHours: { label: 'Non-academic hours', unit: 'hrs' },
  presentHours: { label: 'Present hours (total)', unit: 'hrs' },
  nonAcademicPct: { label: `Non-academic % (of ${NON_ACADEMIC_TARGET_HOURS} hrs)`, unit: '%' },
  overallPct: { label: 'Overall attendance %', unit: '%' },
};

export interface ReportFilters {
  metric: ReportMetric;
  operator: ReportOperator;
  value: number | null; // null = no threshold
  committee: string;    // '' = all
  category: '' | 'normal' | 'scholarship';
  department: string;   // '' = all
}

export const filterReportRows = (rows: StudentReportRow[], f: ReportFilters): StudentReportRow[] =>
  rows
    .filter((r) => {
      if (f.committee && r.committeeKey !== f.committee) return false;
      if (f.category && r.category !== f.category) return false;
      if (f.department && r.department !== f.department) return false;
      if (f.value !== null && Number.isFinite(f.value)) {
        const v = r[f.metric];
        if (f.operator === 'gte' ? v < f.value : v >= f.value) return false;
      }
      return true;
    })
    .sort((a, b) => b[f.metric] - a[f.metric] || a.name.localeCompare(b.name));

/** "Non-academic hours ≥ 30 hrs • Committee: Media" */
export const describeFilters = (
  f: ReportFilters,
  extra: { from?: string; to?: string; committeeName?: string }
): string => {
  const parts: string[] = [];
  if (f.value !== null && Number.isFinite(f.value)) {
    const m = METRIC_LABELS[f.metric];
    parts.push(`${m.label} ${f.operator === 'gte' ? '≥' : '<'} ${f.value} ${m.unit}`);
  }
  if (f.committee) parts.push(`Committee: ${extra.committeeName || f.committee}`);
  if (f.category) parts.push(`Category: ${f.category === 'scholarship' ? 'Scholarship' : 'OD'}`);
  if (f.department) parts.push(`Department: ${f.department}`);
  if (extra.from || extra.to) parts.push(`Sessions: ${extra.from || 'start'} to ${extra.to || 'today'}`);
  return parts.length ? parts.join(' • ') : 'All approved students';
};
