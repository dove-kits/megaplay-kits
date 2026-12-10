'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../context/AuthContext';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { getAppSettings } from '@/lib/services/settingsService';
import { getStudentByEmail, Student } from '@/lib/services/studentService';
import {
  getAllSessions,
  getLocalDateString,
  getSessionHoursBreakdown,
  getSessionsSummaryWithTimes,
  NonAcademicDaysMap,
  NON_ACADEMIC_START,
  formatHours,
  formatTime12,
  NON_ACADEMIC_TARGET_HOURS,
  Session,
} from '@/lib/services/sessionService';
import { getStudentAttendance, AttendanceRecord } from '@/lib/services/attendanceService';

// Which marked categories count as Present. Remove 'lab' to exclude lab sessions.
const COUNTED_CATEGORIES: Array<'od' | 'scholarship' | 'lab'> = ['od', 'scholarship', 'lab'];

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
  nonAcademicDay: boolean;
}

const daysAgo = (n: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return getLocalDateString(d);
};

// Parse YYYY-MM-DD as a LOCAL date (new Date('YYYY-MM-DD') is UTC)
const parseLocalDate = (s: string) => new Date(`${s}T00:00:00`);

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

export default function CoordinatorViewAttendancePage() {
  const { user, loading: authLoading, signOut } = useAuth();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentYear, setCurrentYear] = useState<string | null>(null);
  const [coordinator, setCoordinator] = useState<Student | null>(null);
  const [allSessions, setAllSessions] = useState<Session[]>([]);
  const [nonAcademicDays, setNonAcademicDays] = useState<NonAcademicDaysMap>({});
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Filters
  const [dateFilter, setDateFilter] = useState<'all' | 'last7' | 'last30'>('all');
  const [searchDate, setSearchDate] = useState('');

  const loadAttendanceData = useCallback(async () => {
    if (!user?.email) return;

    setLoading(true);
    setError(null);

    try {
      const settings = await getAppSettings();
      if (!settings?.currentYear) {
        setError('No active year is configured. Please contact the admin.');
        return;
      }

      const year = settings.currentYear;
      setCurrentYear(year);

      const profile = await getStudentByEmail(year, user.email);
      if (!profile) {
        alert('Coordinator profile not found. Please complete onboarding first.');
        router.push('/attendance/coordinator/onboarding');
        return;
      }
      setCoordinator(profile);

      // Only this coordinator's records; sessions (with their times) from the 5-minute cache;
      // summary doc (1 read) for the non-academic day flags
      const [sessions, records, summary] = await Promise.all([
        getAllSessions(year),
        getStudentAttendance(year, profile.regno),
        getSessionsSummaryWithTimes(year),
      ]);

      setNonAcademicDays(summary.nonAcademicDays || {});
      setAllSessions(sessions.filter((s) => s.status !== 'cancelled'));
      setAttendanceRecords(records.filter((r) => COUNTED_CATEGORIES.includes(r.markedCategory)));
    } catch (err) {
      console.error('Failed to load attendance:', err);
      setError('Could not load your attendance. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, [user, router]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push('/login');
      return;
    }
    loadAttendanceData();
  }, [user, authLoading, router, loadAttendanceData]);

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

  const today = getLocalDateString();

  const { rows, maxSessionNumber, stats } = useMemo(() => {
    // Present lookup by sessionId (not date + number)
    const presentBySession = new Map(attendanceRecords.map((r) => [r.sessionId, r]));

    // Future sessions are not shown or counted
    const visible = allSessions.filter((s) => s.date && s.date <= today);
    const max = visible.reduce((m, s) => Math.max(m, s.sessionNumber || 0), 0);

    const byDate = new Map<string, Session[]>();
    visible.forEach((s) => {
      const list = byDate.get(s.date) || [];
      list.push(s);
      byDate.set(s.date, list);
    });

    let presentCount = 0;
    let presentHours = 0;        // before + after 5 PM
    let heldHours = 0;           // all sessions held so far (present + absent)
    let nonAcademicHours = 0;    // present non-academic hours (after the cutoff, or any time on a non-academic day)

    const dateRows: DateRow[] = Array.from(byDate.keys())
      .sort((a, b) => b.localeCompare(a)) // newest first
      .map((date) => {
        const list = byDate.get(date)!;
        const nonAcadDay = nonAcademicDays[date] === true;
        let rowPresent = 0;
        let rowHeld = 0;

        list.forEach((s) => {
          const h = getSessionHoursBreakdown(s, nonAcadDay);
          if (presentBySession.has(s.sessionId)) {
            presentCount++;
            presentHours += h.total;
            nonAcademicHours += h.nonAcademic;
            heldHours += h.total;
            rowPresent += h.total;
            rowHeld += h.total;
          } else if (date !== today) {
            heldHours += h.total;
            rowHeld += h.total;
          }
          // today + not marked yet: pending, not counted
        });

        const cells: Cell[] = [];
        for (let n = 1; n <= max; n++) {
          const atN = list.filter((s) => s.sessionNumber === n);
          if (atN.length === 0) {
            cells.push({ sessionNumber: n, status: 'none', title: 'No session' });
            continue;
          }

          const attended = atN.find((s) => presentBySession.has(s.sessionId));
          const s = attended || atN[0];
          const h = getSessionHoursBreakdown(s, nonAcadDay);
          const timeLabel = h.hasTimes
            ? `${formatTime12(s.startTime)}–${formatTime12(s.endTime)} • ${formatHours(h.total)} hrs` +
              (h.nonAcademic > 0 ? ` (${formatHours(h.nonAcademic)} non-academic)` : '')
            : 'Time not set • 0 hrs';
          const label = `${s.name || `Session ${n}`} • ${timeLabel}`;

          if (attended) {
            const cat = presentBySession.get(attended.sessionId)?.markedCategory || '';
            cells.push({ sessionNumber: n, status: 'present', title: `${label} • Present (${cat.toUpperCase()})` });
          } else if (date === today) {
            cells.push({ sessionNumber: n, status: 'pending', title: `${label} • Not marked yet` });
          } else {
            cells.push({ sessionNumber: n, status: 'absent', title: `${label} • Absent` });
          }
        }

        return { date, cells, presentHours: rowPresent, heldHours: rowHeld, nonAcademicDay: nonAcadDay };
      });

    const overall = heldHours > 0 ? (presentHours / heldHours) * 100 : 0;
    const nonAcademic = (nonAcademicHours / NON_ACADEMIC_TARGET_HOURS) * 100;

    return {
      rows: dateRows,
      maxSessionNumber: max,
      stats: {
        presentCount,
        presentHours,
        heldHours,
        nonAcademicHours,
        overallPercentage: parseFloat(overall.toFixed(1)),
        nonAcademicPercentage: Math.min(parseFloat(nonAcademic.toFixed(1)), 100),
      },
    };
  }, [allSessions, attendanceRecords, nonAcademicDays, today]);

  const filteredAttendance = useMemo(() => {
    let list = rows;
    if (searchDate) list = list.filter((r) => r.date === searchDate);
    if (dateFilter === 'last7') {
      const from = daysAgo(7);
      list = list.filter((r) => r.date >= from);
    } else if (dateFilter === 'last30') {
      const from = daysAgo(30);
      list = list.filter((r) => r.date >= from);
    }
    return list;
  }, [rows, searchDate, dateFilter]);

  const formatDate = (dateStr: string): string =>
    parseLocalDate(dateStr).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  const getDayName = (dateStr: string): string =>
    parseLocalDate(dateStr).toLocaleDateString('en-IN', { weekday: 'short' });

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center relative overflow-hidden bg-[#000000]">
        <div className="fixed inset-0 bg-gradient-to-br from-[#0a0a0f] via-[#050508] to-[#000000]"></div>
        <div className="fixed top-0 left-0 w-full h-full bg-[radial-gradient(ellipse_at_top,rgba(147,51,234,0.08),transparent_50%)]"></div>
        <div className="fixed top-0 -left-40 w-[500px] h-[500px] bg-purple-500/12 rounded-full blur-[110px] animate-pulse"></div>
        <div className="fixed bottom-0 -right-40 w-[500px] h-[500px] bg-pink-500/12 rounded-full blur-[110px] animate-pulse"></div>

        <div className="relative z-10 text-center">
          <div className="w-12 h-12 border-4 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-white">Loading attendance...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center relative overflow-hidden bg-[#000000] px-4">
        <div className="fixed inset-0 bg-gradient-to-br from-[#0a0a0f] via-[#050508] to-[#000000]"></div>
        <div className="relative z-10 max-w-md w-full bg-white/5 backdrop-blur-xl border border-red-400/30 rounded-3xl p-8 text-center shadow-2xl">
          <p className="text-white font-semibold text-lg mb-2">Something went wrong</p>
          <p className="text-white/60 text-sm mb-6">{error}</p>
          <div className="flex gap-3 justify-center">
            <button
              onClick={loadAttendanceData}
              className="px-5 py-2.5 bg-gradient-to-r from-purple-500 to-pink-600 hover:from-purple-600 hover:to-pink-700 text-white text-sm font-medium rounded-xl transition-all"
            >
              Try again
            </button>
            <Link
              href="/attendance/coordinator/dashboard"
              className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-white text-sm font-medium rounded-xl transition-all"
            >
              Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!user || !coordinator) {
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
      <div className="fixed top-0 left-0 w-full h-full bg-[radial-gradient(ellipse_at_top,rgba(147,51,234,0.08),transparent_50%)]"></div>
      <div className="fixed top-0 -left-40 w-[500px] h-[500px] bg-purple-500/12 rounded-full blur-[110px]"></div>
      <div className="fixed bottom-0 -right-40 w-[500px] h-[500px] bg-pink-500/12 rounded-full blur-[110px]"></div>
      <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300px] h-[300px] bg-indigo-500/8 rounded-full blur-[90px]"></div>

      <div className="relative z-10">
        {/* Header */}
        <header className="bg-white/5 backdrop-blur-xl border-b border-white/10 sticky top-0 z-50">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Link
                href="/attendance/coordinator/dashboard"
                aria-label="Back to dashboard"
                className="w-10 h-10 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center transition-colors"
              >
                <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
              </Link>
              <div className="flex items-center justify-center">
                <Image src="/klo2.svg" alt="Logo" width={50} height={50} className="drop-shadow-2xl" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-bold bg-gradient-to-r from-white to-slate-200 bg-clip-text text-transparent">
                  My Attendance
                </h1>
                <p className="text-xs text-purple-400 font-medium">
                  Year {currentYear || 'N/A'} • {coordinator.name}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 sm:gap-4">
              <div className="text-right hidden sm:block">
                <p className="text-sm font-medium text-white">{coordinator.regno}</p>
                <p className="text-xs text-white/60">{coordinator.department}</p>
              </div>
              <button
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="px-3 sm:px-4 py-2 bg-gradient-to-r from-red-500 to-rose-600 hover:from-red-600 hover:to-rose-700 text-white text-xs sm:text-sm font-medium rounded-xl transition-all disabled:opacity-50"
              >
                {isLoggingOut ? 'Logging out...' : 'Logout'}
              </button>
            </div>
          </div>
        </header>

        <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-10 animate-[fadeInUp_0.7s_ease-out]">
          <div className="space-y-6">
            {/* Statistics Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {/* Present Hours */}
              <div className="bg-white/5 backdrop-blur-xl border border-emerald-500/30 rounded-2xl p-4 sm:p-6 shadow-2xl">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] sm:text-xs text-emerald-300 uppercase tracking-wider font-medium">
                    Present Hours
                  </p>
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <p className="text-2xl sm:text-3xl font-bold text-emerald-400 mb-1">
                  {formatHours(stats.presentHours)}
                  <span className="text-base sm:text-lg font-semibold ml-1">hrs</span>
                </p>
                <p className="text-[10px] sm:text-xs text-white/60">
                  {stats.presentCount} session{stats.presentCount === 1 ? '' : 's'} attended
                </p>
              </div>

              {/* Non-Academic Hours */}
              <div className="bg-white/5 backdrop-blur-xl border border-amber-500/30 rounded-2xl p-4 sm:p-6 shadow-2xl">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] sm:text-xs text-amber-300 uppercase tracking-wider font-medium">
                    Non-Academic Hours
                  </p>
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                  </svg>
                </div>
                <p className="text-2xl sm:text-3xl font-bold text-amber-400 mb-1">
                  {formatHours(stats.nonAcademicHours)}
                  <span className="text-base sm:text-lg font-semibold ml-1">hrs</span>
                </p>
                <p className="text-[10px] sm:text-xs text-white/60">After {formatTime12(NON_ACADEMIC_START)} + non-academic days</p>
              </div>

              {/* Overall Percentage */}
              <div className="bg-white/5 backdrop-blur-xl border border-blue-500/30 rounded-2xl p-4 sm:p-6 shadow-2xl">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] sm:text-xs text-blue-300 uppercase tracking-wider font-medium">
                    Overall
                  </p>
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
                <p className="text-[10px] sm:text-xs text-white/60">
                  {formatHours(stats.presentHours)} of {formatHours(stats.heldHours)} hrs held
                </p>
              </div>

              {/* Non-Academic Percentage */}
              <div className="bg-white/5 backdrop-blur-xl border border-purple-500/30 rounded-2xl p-4 sm:p-6 shadow-2xl">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] sm:text-xs text-purple-300 uppercase tracking-wider font-medium">
                    Non-Academic %
                  </p>
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
                <p className="text-[10px] sm:text-xs text-white/60">
                  {formatHours(stats.nonAcademicHours)} of {NON_ACADEMIC_TARGET_HOURS} hrs
                </p>
              </div>
            </div>

            {/* Filters */}
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-6 shadow-2xl">
              <div className="flex flex-col md:flex-row gap-4">
                <div className="flex-1">
                  <label htmlFor="searchDate" className="block text-sm font-medium text-white mb-2">
                    Search by Date
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="searchDate"
                      type="date"
                      value={searchDate}
                      max={today}
                      onChange={(e) => setSearchDate(e.target.value)}
                      className="flex-1 min-w-0 bg-white/5 border border-white/20 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-purple-500 [color-scheme:dark]"
                    />
                    {searchDate && (
                      <button
                        onClick={() => setSearchDate('')}
                        className="px-4 rounded-2xl bg-white/10 hover:bg-white/20 text-white text-sm transition-all"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex-1">
                  <p className="block text-sm font-medium text-white mb-2">Date Range</p>
                  <div className="flex gap-2">
                    {([
                      ['all', 'All', 'All'],
                      ['last7', 'Last 7 Days', '7d'],
                      ['last30', 'Last 30 Days', '30d'],
                    ] as const).map(([key, long, short]) => (
                      <button
                        key={key}
                        onClick={() => setDateFilter(key)}
                        aria-pressed={dateFilter === key}
                        className={`flex-1 px-4 py-3 rounded-xl text-sm font-medium transition-all ${
                          dateFilter === key
                            ? 'bg-purple-500/20 border border-purple-400/60 text-purple-100'
                            : 'bg-white/5 border border-white/20 text-white/80 hover:bg-white/10'
                        }`}
                      >
                        <span className="hidden sm:inline">{long}</span>
                        <span className="sm:hidden">{short}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Attendance Grid */}
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl overflow-hidden shadow-2xl">
              <div className="p-6 border-b border-white/10">
                <h3 className="text-xl font-bold text-white">My Attendance Records</h3>
                <p className="text-sm text-white/60 mt-1">
                  Date-wise session attendance history
                  <span className="text-amber-300/80"> • ● = not marked yet today</span>
                </p>
              </div>

              <div className="overflow-x-auto">
                {filteredAttendance.length === 0 ? (
                  <div className="p-12 text-center">
                    <svg className="w-16 h-16 text-white/30 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
                    </svg>
                    <p className="text-white/60 text-lg">
                      {rows.length === 0 ? 'No sessions have been held yet' : 'No attendance records found'}
                    </p>
                    <p className="text-white/40 text-sm mt-2">
                      {rows.length === 0 ? 'Check back after your first session' : 'Try adjusting your filters'}
                    </p>
                  </div>
                ) : (
                  <table className="w-full">
                    <thead className="bg-black/20 border-b border-white/10">
                      <tr>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-slate-200 sticky left-0 bg-[#0a0a0f] z-10">
                          Date
                        </th>
                        {Array.from({ length: maxSessionNumber }, (_, i) => i + 1).map((sessionNum) => (
                          <th key={sessionNum} className="px-6 py-4 text-center text-sm font-semibold text-slate-200">
                            <span className="hidden sm:inline">Session {sessionNum}</span>
                            <span className="sm:hidden">S{sessionNum}</span>
                          </th>
                        ))}
                        <th className="px-6 py-4 text-right text-sm font-semibold text-slate-200">Hours</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {filteredAttendance.map((row) => (
                        <tr key={row.date} className="hover:bg-white/5 transition-colors">
                          <td className="px-6 py-4 font-medium sticky left-0 bg-[#0a0a0f] z-10">
                            <div className="text-sm text-white whitespace-nowrap">{formatDate(row.date)}</div>
                            <div className="text-xs text-white/50 mt-0.5">
                              {row.date === today ? 'Today' : getDayName(row.date)}
                            </div>
                            {row.nonAcademicDay && (
                              <span className="inline-block mt-1 px-1.5 py-0.5 text-[10px] rounded-md bg-amber-500/15 text-amber-300 border border-amber-400/30 whitespace-nowrap">
                                Non-academic day
                              </span>
                            )}
                          </td>
                          {row.cells.map((cell) => (
                            <td key={cell.sessionNumber} className="px-6 py-4 text-center">
                              {cell.status === 'none' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-10 h-10 text-white/40 text-2xl font-light">
                                  -
                                </span>
                              )}
                              {cell.status === 'present' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-bold text-sm shadow-lg">
                                  P
                                </span>
                              )}
                              {cell.status === 'absent' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 font-bold text-sm shadow-lg">
                                  A
                                </span>
                              )}
                              {cell.status === 'pending' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-300 text-base">
                                  ●
                                </span>
                              )}
                            </td>
                          ))}
                          <td className="px-6 py-4 text-right whitespace-nowrap">
                            <span className="text-sm font-semibold text-emerald-300">{formatHours(row.presentHours)}</span>
                            <span className="text-sm text-white/50"> / {formatHours(row.heldHours)} hrs</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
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
