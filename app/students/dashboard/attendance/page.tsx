'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../context/AuthContext';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { getAppSettings } from '@/lib/services/settingsService';
import { getStudentByEmail, Student } from '@/lib/services/studentService';
import {
  getSessionsSummaryWithTimes,
  getSummaryDates,
  getHoursFromSummary,
  getLocalDateString,
  formatHours,
  formatTime12,
  NON_ACADEMIC_TARGET_HOURS,
  NON_ACADEMIC_START,
  isNonAcademicDay,
  SessionsSummaryDoc,
} from '@/lib/services/sessionService';
import { getStudentAttendanceByDates } from '@/lib/services/attendanceService';

// Which marked categories count as Present. Remove 'lab' to exclude lab sessions.
const COUNTED_CATEGORIES = ['od', 'scholarship', 'lab'];
// How many dates are shown by default / added by "Load older days"
const PAGE_SIZE = 2;

type CellStatus = 'present' | 'absent' | 'pending' | 'none';

interface Cell {
  sessionNumber: number;
  status: CellStatus;
  title: string;
}

interface DateRow {
  date: string;
  cells: Cell[];
  presentHours: number;
  heldHours: number;
}

// Parse YYYY-MM-DD as a LOCAL date (new Date('YYYY-MM-DD') is UTC)
const parseLocalDate = (dateStr: string): Date => new Date(dateStr + 'T00:00:00');

const formatDate = (dateStr: string): string =>
  parseLocalDate(dateStr).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

const getDayName = (dateStr: string): string =>
  parseLocalDate(dateStr).toLocaleDateString('en-IN', { weekday: 'short' });

const getPercentageColor = (percentage: number): string => {
  if (percentage >= 90) return 'text-emerald-400';
  if (percentage >= 75) return 'text-blue-400';
  if (percentage >= 60) return 'text-yellow-400';
  return 'text-red-400';
};

const getBarColor = (percentage: number): string => {
  if (percentage >= 90) return 'bg-emerald-400';
  if (percentage >= 75) return 'bg-blue-400';
  if (percentage >= 60) return 'bg-yellow-400';
  return 'bg-red-400';
};

export default function StudentAttendancePage() {
  const { user, loading: authLoading, signOut } = useAuth();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentYear, setCurrentYear] = useState<string | null>(null);
  const [student, setStudent] = useState<Student | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // From the summary doc (1 read): which dates / session numbers exist + their times
  const [summary, setSummary] = useState<SessionsSummaryDoc>({ dates: {}, times: {}, nonAcademicDays: {} });
  // Session numbers this student attended, per date: { "2026-11-04": Set{1,3} }
  const [attendedByDate, setAttendedByDate] = useState<Record<string, Set<number>>>({});

  // View: latest N dates (default) OR one picked date
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [pickedDate, setPickedDate] = useState('');

  const today = getLocalDateString();

  /**
   * Load: student (1) + summary (1) + this student's attendance records
   * for past/today dates (~1 read per session attended).
   */
  const loadData = useCallback(async () => {
    if (!user?.email) return;

    setLoading(true);
    setError(null);

    try {
      const settings = await getAppSettings();
      if (!settings?.currentYear) {
        alert('No active year configured.');
        router.push('/students/dashboard');
        return;
      }

      const year = settings.currentYear;
      setCurrentYear(year);

      const studentData = await getStudentByEmail(year, user.email);
      if (!studentData) {
        alert('Student record not found.');
        router.push('/students/dashboard');
        return;
      }
      if (studentData.status !== 'approved') {
        router.push('/students');
        return;
      }
      setStudent(studentData);

      const summaryData = await getSessionsSummaryWithTimes(year);
      setSummary(summaryData);

      // Only dates up to today can have attendance
      const heldDates = getSummaryDates(summaryData.dates).filter((d) => d <= today);

      // Throws on failure, so a network error never shows up as "Absent"
      const records = heldDates.length
        ? await getStudentAttendanceByDates(year, studentData.regno, heldDates)
        : [];

      const attended: Record<string, Set<number>> = {};
      records
        .filter((r) => COUNTED_CATEGORIES.includes(r.markedCategory))
        .forEach((r) => {
          (attended[r.date] ||= new Set()).add(r.sessionNumber);
        });
      setAttendedByDate(attended);
    } catch (err) {
      console.error('Failed to load attendance:', err);
      setError('Could not load your attendance. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, [user, router, today]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push('/login');
      return;
    }
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, authLoading]);

  const handleLogout = async () => {
    try {
      setIsLoggingOut(true);
      await signOut();
      router.push('/login');
      router.refresh();
    } catch (err) {
      console.error('Logout failed:', err);
      alert('Failed to logout. Please try again.');
    } finally {
      setIsLoggingOut(false);
    }
  };

  // Dates that have sessions up to today, newest first (0 reads)
  const heldDates = useMemo(
    () => getSummaryDates(summary.dates).filter((d) => d <= today),
    [summary, today]
  );

  // Whole-term statistics from each session's start/end time
  const stats = useMemo(() => {
    let presentCount = 0;
    let presentHours = 0;     // before + after 5 PM
    let heldHours = 0;        // all sessions held so far (present + absent)
    let nonAcademicHours = 0; // present non-academic hours (after the cutoff, or any time on a non-academic day)

    heldDates.forEach((date) => {
      const attended = attendedByDate[date];
      (summary.dates[date] || []).forEach((n) => {
        const h = getHoursFromSummary(summary, date, n);
        if (attended?.has(n)) {
          presentCount++;
          presentHours += h.total;
          nonAcademicHours += h.nonAcademic;
          heldHours += h.total;
        } else if (date !== today) {
          heldHours += h.total;
        }
        // today + not marked yet: pending, not counted
      });
    });

    const overall = heldHours > 0 ? (presentHours / heldHours) * 100 : 0;
    const nonAcademic = (nonAcademicHours / NON_ACADEMIC_TARGET_HOURS) * 100;

    return {
      presentCount,
      presentHours,
      heldHours,
      nonAcademicHours,
      overallPercentage: parseFloat(overall.toFixed(1)),
      nonAcademicPercentage: Math.min(parseFloat(nonAcademic.toFixed(1)), 100),
    };
  }, [heldDates, attendedByDate, summary, today]);

  // Highest session number on any held date = number of grid columns
  const maxSessionNumber = useMemo(
    () => heldDates.reduce((max, d) => Math.max(max, ...(summary.dates[d] || [0])), 0),
    [heldDates, summary]
  );

  // Dates shown right now
  const visibleDates = useMemo(
    () => (pickedDate ? [pickedDate] : heldDates.slice(0, visibleCount)),
    [pickedDate, heldDates, visibleCount]
  );

  // Rows for the grid (0 reads: everything is already loaded)
  const rows: DateRow[] = useMemo(
    () =>
      visibleDates.map((date) => {
        const existing = new Set(summary.dates[date] || []);
        const attended = attendedByDate[date];
        let rowPresent = 0;
        let rowHeld = 0;

        const cells: Cell[] = [];
        for (let n = 1; n <= maxSessionNumber; n++) {
          if (!existing.has(n)) {
            cells.push({ sessionNumber: n, status: 'none', title: 'No session' });
            continue;
          }

          const h = getHoursFromSummary(summary, date, n);
          const t = summary.times?.[date]?.[String(n)];
          const label = h.hasTimes
            ? `Session ${n} • ${formatTime12(t?.start)}–${formatTime12(t?.end)} • ${formatHours(h.total)} hrs` +
              (h.nonAcademic > 0 ? ` (${formatHours(h.nonAcademic)} non-academic)` : '')
            : `Session ${n} • Time not set • 0 hrs`;

          if (attended?.has(n)) {
            rowPresent += h.total;
            rowHeld += h.total;
            cells.push({ sessionNumber: n, status: 'present', title: `${label} • Present` });
          } else if (date === today) {
            cells.push({ sessionNumber: n, status: 'pending', title: `${label} • Not marked yet` });
          } else {
            rowHeld += h.total;
            cells.push({ sessionNumber: n, status: 'absent', title: `${label} • Absent` });
          }
        }

        return { date, cells, presentHours: rowPresent, heldHours: rowHeld };
      }),
    [visibleDates, summary, attendedByDate, maxSessionNumber, today]
  );

  const hasOlderDates = !pickedDate && visibleCount < heldDates.length;

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center relative overflow-hidden bg-[#000000]">
        <div className="absolute inset-0 bg-gradient-to-br from-[#0a0a0f] via-[#050508] to-[#000000]"></div>
        <div className="absolute top-0 left-0 w-full h-full bg-[radial-gradient(ellipse_at_top,rgba(59,130,246,0.08),transparent_50%)]"></div>
        <div className="absolute top-20 -left-40 w-80 h-80 bg-blue-500/15 rounded-full blur-[110px] animate-pulse"></div>
        <div className="absolute bottom-20 -right-40 w-80 h-80 bg-purple-500/15 rounded-full blur-[110px] animate-pulse"></div>

        <div className="relative z-10 text-center">
          <div className="w-12 h-12 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-white">Loading attendance...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center relative overflow-hidden bg-[#000000] px-4">
        <div className="absolute inset-0 bg-gradient-to-br from-[#0a0a0f] via-[#050508] to-[#000000]"></div>
        <div className="relative z-10 max-w-md w-full bg-white/5 backdrop-blur-xl border border-red-400/30 rounded-3xl p-8 text-center shadow-2xl">
          <p className="text-white font-semibold text-lg mb-2">Something went wrong</p>
          <p className="text-white/60 text-sm mb-6">{error}</p>
          <div className="flex gap-3 justify-center">
            <button
              onClick={loadData}
              className="px-5 py-2.5 bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-600 hover:to-purple-700 text-white text-sm font-medium rounded-xl transition-all"
            >
              Try again
            </button>
            <Link
              href="/students/dashboard"
              className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-white text-sm font-medium rounded-xl transition-all"
            >
              Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!student) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#000000] text-white">
        <p>Redirecting...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen relative overflow-hidden bg-[#000000]">
      {/* Background System */}
      <div className="fixed inset-0 bg-gradient-to-br from-[#0a0a0f] via-[#050508] to-[#000000]"></div>
      <div className="fixed top-0 left-0 w-full h-full bg-[radial-gradient(ellipse_at_top,rgba(59,130,246,0.08),transparent_50%)]"></div>
      <div className="fixed top-0 -left-40 w-[500px] h-[500px] bg-blue-500/12 rounded-full blur-[110px]"></div>
      <div className="fixed bottom-0 -right-40 w-[500px] h-[500px] bg-purple-500/12 rounded-full blur-[110px]"></div>
      <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300px] h-[300px] bg-indigo-500/8 rounded-full blur-[90px]"></div>

      <div className="relative z-10">
        {/* Header */}
        <header className="bg-white/5 backdrop-blur-xl border-b border-white/10 sticky top-0 z-50">
          <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Link
                href="/students/dashboard"
                aria-label="Back to dashboard"
                className="w-10 h-10 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center transition-all hover:-translate-y-[1px] active:translate-y-[1px]"
              >
                <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
              </Link>
              <div className="flex items-center justify-center">
                <Image src="/klo2.svg" alt="Logo" width={50} height={50} className="drop-shadow-2xl" />
              </div>
              <div>
                <h1 className="text-2xl font-bold bg-gradient-to-r from-white to-slate-200 bg-clip-text text-transparent">
                  Attendance Details
                </h1>
                <p className="text-xs text-indigo-400 font-medium">
                  Year {currentYear || 'N/A'} • {student.name}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <div className="text-right hidden sm:block">
                <p className="text-sm font-medium text-white">{student.regno}</p>
                <p className="text-xs text-white/60">{student.department}</p>
              </div>
              <button
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="px-4 py-2 bg-gradient-to-r from-red-500 to-rose-600 hover:from-red-600 hover:to-rose-700 text-white text-sm font-medium rounded-xl transition-all disabled:opacity-50"
              >
                {isLoggingOut ? 'Logging out...' : 'Logout'}
              </button>
            </div>
          </div>
        </header>

        <main className="max-w-7xl mx-auto px-6 py-10 animate-[fadeInUp_0.7s_ease-out]">
          <div className="space-y-8">
            {/* Statistics Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {/* Present Hours */}
              <div className="bg-gradient-to-br from-emerald-500/20 to-green-600/20 border border-emerald-500/30 rounded-xl sm:rounded-2xl p-4 sm:p-6">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] sm:text-xs text-emerald-200/80 uppercase tracking-wider">Present Hours</p>
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <p className="text-2xl sm:text-3xl font-bold text-emerald-100 mb-1">
                  {formatHours(stats.presentHours)}
                  <span className="text-base sm:text-lg font-semibold ml-1">hrs</span>
                </p>
                <p className="text-[10px] sm:text-xs text-emerald-200/60">
                  {stats.presentCount} session{stats.presentCount === 1 ? '' : 's'} attended
                </p>
              </div>

              {/* Non-Academic Hours */}
              <div className="bg-gradient-to-br from-amber-500/20 to-orange-600/20 border border-amber-500/30 rounded-xl sm:rounded-2xl p-4 sm:p-6">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] sm:text-xs text-amber-200/80 uppercase tracking-wider">Non-Academic Hours</p>
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-amber-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                  </svg>
                </div>
                <p className="text-2xl sm:text-3xl font-bold text-amber-100 mb-1">
                  {formatHours(stats.nonAcademicHours)}
                  <span className="text-base sm:text-lg font-semibold ml-1">hrs</span>
                </p>
                <p className="text-[10px] sm:text-xs text-amber-200/60">After {formatTime12(NON_ACADEMIC_START)} + non-academic days</p>
              </div>

              {/* Overall Percentage */}
              <div className="bg-gradient-to-br from-blue-500/20 to-cyan-600/20 border border-blue-500/30 rounded-xl sm:rounded-2xl p-4 sm:p-6">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] sm:text-xs text-blue-200/80 uppercase tracking-wider">Overall</p>
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-blue-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                </div>
                <p className={`text-2xl sm:text-3xl font-bold mb-1 ${getPercentageColor(stats.overallPercentage)}`}>
                  {stats.overallPercentage}%
                </p>
                <div className="w-full h-1.5 bg-white/10 rounded-full overflow-hidden mb-1.5">
                  <div
                    className={`h-full ${getBarColor(stats.overallPercentage)} rounded-full transition-all duration-700`}
                    style={{ width: `${stats.overallPercentage}%` }}
                  />
                </div>
                <p className="text-[10px] sm:text-xs text-blue-200/60">
                  {formatHours(stats.presentHours)} of {formatHours(stats.heldHours)} hrs held
                </p>
              </div>

              {/* Non-Academic Percentage */}
              <div className="bg-gradient-to-br from-purple-500/20 to-pink-600/20 border border-purple-500/30 rounded-xl sm:rounded-2xl p-4 sm:p-6">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] sm:text-xs text-purple-200/80 uppercase tracking-wider">Non-Academic %</p>
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-purple-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <p className={`text-2xl sm:text-3xl font-bold mb-1 ${getPercentageColor(stats.nonAcademicPercentage)}`}>
                  {stats.nonAcademicPercentage}%
                </p>
                <div className="w-full h-1.5 bg-white/10 rounded-full overflow-hidden mb-1.5">
                  <div
                    className={`h-full ${getBarColor(stats.nonAcademicPercentage)} rounded-full transition-all duration-700`}
                    style={{ width: `${stats.nonAcademicPercentage}%` }}
                  />
                </div>
                <p className="text-[10px] sm:text-xs text-purple-200/60">
                  {formatHours(stats.nonAcademicHours)} of {NON_ACADEMIC_TARGET_HOURS} hrs
                </p>
              </div>
            </div>

            {/* Date Picker */}
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-6 shadow-2xl">
              <div className="flex flex-col md:flex-row gap-4 md:items-end">
                <div className="flex-1">
                  <label htmlFor="pickDate" className="block text-sm font-medium text-white mb-2">
                    View a specific date
                  </label>
                  <select
                    id="pickDate"
                    value={pickedDate}
                    onChange={(e) => setPickedDate(e.target.value)}
                    className="w-full bg-white/5 border border-white/20 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 [&>option]:bg-slate-800 [&>option]:text-white"
                  >
                    <option value="">Latest {PAGE_SIZE} days</option>
                    {heldDates.map((date) => (
                      <option key={date} value={date}>
                        {formatDate(date)} ({date === today ? 'Today' : getDayName(date)})
                      </option>
                    ))}
                  </select>
                </div>

                {pickedDate && (
                  <button
                    onClick={() => {
                      setPickedDate('');
                      setVisibleCount(PAGE_SIZE);
                    }}
                    className="px-5 py-3 rounded-2xl bg-indigo-500/20 border border-indigo-400/60 text-indigo-100 text-sm font-medium hover:bg-indigo-500/30 transition-all"
                  >
                    Back to latest {PAGE_SIZE} days
                  </button>
                )}
              </div>
            </div>

            {/* Attendance Grid */}
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl sm:rounded-3xl overflow-hidden shadow-2xl">
              <div className="p-4 sm:p-6 border-b border-white/10">
                <h3 className="text-lg sm:text-xl font-bold text-white">Attendance Records</h3>
                <p className="text-xs sm:text-sm text-white/60 mt-1">
                  Tap a cell to see its time and hours
                  <span className="text-amber-300/80"> • ● = not marked yet today</span>
                </p>
              </div>

              <div className="overflow-x-auto">
                {heldDates.length === 0 ? (
                  <div className="p-8 sm:p-12 text-center">
                    <svg className="w-12 h-12 sm:w-16 sm:h-16 text-white/30 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
                    </svg>
                    <p className="text-white/60 text-base sm:text-lg">No sessions yet</p>
                    <p className="text-white/40 text-xs sm:text-sm mt-2">Check back after the first session</p>
                  </div>
                ) : (
                  <table className="w-full">
                    <thead className="bg-black/20 border-b border-white/10">
                      <tr>
                        <th className="px-3 sm:px-6 py-3 sm:py-4 text-left text-xs sm:text-sm font-semibold text-slate-200 sticky left-0 bg-[#0a0a0f] z-10">
                          Date
                        </th>
                        <th className="px-3 sm:px-6 py-3 sm:py-4 text-left text-xs sm:text-sm font-semibold text-slate-200">
                          Day
                        </th>
                        {Array.from({ length: maxSessionNumber }, (_, i) => i + 1).map((sessionNum) => (
                          <th
                            key={sessionNum}
                            className="px-2 sm:px-6 py-3 sm:py-4 text-center text-xs sm:text-sm font-semibold text-slate-200"
                          >
                            <span className="hidden sm:inline">Session {sessionNum}</span>
                            <span className="sm:hidden">S{sessionNum}</span>
                          </th>
                        ))}
                        <th className="px-3 sm:px-6 py-3 sm:py-4 text-right text-xs sm:text-sm font-semibold text-slate-200">
                          Hours
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {rows.map((row) => (
                        <tr key={row.date} className="hover:bg-white/5 transition-colors">
                          <td className="px-3 sm:px-6 py-3 sm:py-4 font-medium text-white sticky left-0 bg-[#0a0a0f] z-10">
                            <div className="text-xs sm:text-sm whitespace-nowrap">{formatDate(row.date)}</div>
                            {isNonAcademicDay(summary, row.date) && (
                              <span className="inline-block mt-1 px-1.5 py-0.5 text-[10px] rounded-md bg-amber-500/15 text-amber-300 border border-amber-400/30 whitespace-nowrap font-normal">
                                Non-academic day
                              </span>
                            )}
                          </td>
                          <td className="px-3 sm:px-6 py-3 sm:py-4 text-xs sm:text-sm text-white/70">
                            {row.date === today ? 'Today' : getDayName(row.date)}
                          </td>
                          {row.cells.map((cell) => (
                            <td key={cell.sessionNumber} className="px-2 sm:px-6 py-3 sm:py-4 text-center">
                              {cell.status === 'none' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 text-white/40 text-xl sm:text-2xl font-light">
                                  -
                                </span>
                              )}
                              {cell.status === 'present' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-bold text-xs sm:text-sm shadow-lg">
                                  P
                                </span>
                              )}
                              {cell.status === 'absent' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 font-bold text-xs sm:text-sm shadow-lg">
                                  A
                                </span>
                              )}
                              {cell.status === 'pending' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-300 text-sm sm:text-base">
                                  ●
                                </span>
                              )}
                            </td>
                          ))}
                          <td className="px-3 sm:px-6 py-3 sm:py-4 text-right whitespace-nowrap">
                            <span className="text-xs sm:text-sm font-semibold text-emerald-300">{formatHours(row.presentHours)}</span>
                            <span className="text-xs sm:text-sm text-white/50"> / {formatHours(row.heldHours)} hrs</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Load older days */}
              {hasOlderDates && (
                <div className="p-4 sm:p-6 border-t border-white/10 text-center">
                  <button
                    onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                    className="px-6 py-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/20 text-white text-sm font-medium transition-all"
                  >
                    Load older days
                  </button>
                </div>
              )}
            </div>
          </div>
        </main>
      </div>

      <style jsx global>{`
        @keyframes fadeInUp {
          from {
            opacity: 0;
            transform: translateY(30px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
      `}</style>
    </div>
  );
}
