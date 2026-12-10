'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../context/AuthContext';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { getAppSettings } from '@/lib/services/settingsService';
import { getStudentByEmail, Student } from '@/lib/services/studentService';
import { getAllSessions, getLocalDateString, Session } from '@/lib/services/sessionService';
import { getStudentAttendance, AttendanceRecord } from '@/lib/services/attendanceService';

// ---------- Rules ----------
const HOURS_PER_SESSION = 2;   // every Present = 2 hours
const TARGET_HOURS = 40;       // percentage is always out of 40 hours
// Which marked categories count as Present. Remove 'lab' to exclude lab sessions.
const COUNTED_CATEGORIES: Array<'od' | 'scholarship' | 'lab'> = ['od', 'scholarship', 'lab'];

// ---------- Types ----------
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

type RangeFilter = 'all' | 'last7' | 'last30';

// ---------- Helpers ----------
const daysAgo = (n: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return getLocalDateString(d);
};

// Parse YYYY-MM-DD as a LOCAL date (new Date('YYYY-MM-DD') is UTC)
const parseLocalDate = (s: string) => new Date(`${s}T00:00:00`);

const formatDate = (s: string) =>
  parseLocalDate(s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

const getDayName = (s: string) =>
  parseLocalDate(s).toLocaleDateString('en-IN', { weekday: 'short' });

const getProgressTone = (pct: number) => {
  if (pct >= 100) return { text: 'text-emerald-400', bar: 'from-emerald-400 to-teal-400', ring: 'border-emerald-500/30' };
  if (pct >= 75) return { text: 'text-blue-400', bar: 'from-blue-400 to-indigo-400', ring: 'border-blue-500/30' };
  if (pct >= 50) return { text: 'text-yellow-400', bar: 'from-yellow-400 to-amber-400', ring: 'border-yellow-500/30' };
  return { text: 'text-red-400', bar: 'from-red-400 to-rose-400', ring: 'border-red-500/30' };
};

export default function CoordinatorViewAttendancePage() {
  const { user, loading: authLoading, signOut } = useAuth();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentYear, setCurrentYear] = useState<string | null>(null);
  const [coordinator, setCoordinator] = useState<Student | null>(null);
  const [allSessions, setAllSessions] = useState<Session[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Filters
  const [rangeFilter, setRangeFilter] = useState<RangeFilter>('all');
  const [searchDate, setSearchDate] = useState('');

  // ---------- Load ----------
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
        router.push('/attendance/coordinator/onboarding');
        return;
      }
      setCoordinator(profile);

      // Only THIS coordinator's records (not the whole year), sessions from cache
      const [sessions, records] = await Promise.all([
        getAllSessions(year),
        getStudentAttendance(year, profile.regno),
      ]);

      setAllSessions(sessions.filter((s) => s.status !== 'cancelled'));
      setAttendanceRecords(
        records.filter((r) => COUNTED_CATEGORIES.includes(r.markedCategory))
      );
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

  // ---------- Calculation ----------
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
    let absentCount = 0;
    let pendingCount = 0;

    const dateRows: DateRow[] = Array.from(byDate.keys())
      .sort((a, b) => b.localeCompare(a)) // newest first
      .map((date) => {
        const list = byDate.get(date)!;
        let rowPresent = 0;
        let rowHeld = 0;

        // Totals: every session counts once
        list.forEach((s) => {
          if (presentBySession.has(s.sessionId)) {
            presentCount++;
            rowPresent++;
            rowHeld++;
          } else if (date === today) {
            pendingCount++; // today, not marked yet -> not absent yet
          } else {
            absentCount++;
            rowHeld++;
          }
        });

        // Grid cells by session number
        const cells: Cell[] = [];
        for (let n = 1; n <= max; n++) {
          const atN = list.filter((s) => s.sessionNumber === n);
          if (atN.length === 0) {
            cells.push({ sessionNumber: n, status: 'none', title: 'No session' });
            continue;
          }

          const attended = atN.find((s) => presentBySession.has(s.sessionId));
          const name = (attended || atN[0]).name || `Session ${n}`;

          if (attended) {
            const cat = presentBySession.get(attended.sessionId)?.markedCategory || '';
            cells.push({
              sessionNumber: n,
              status: 'present',
              title: `${name} • Present (${cat.toUpperCase()}) • +${HOURS_PER_SESSION} hrs`,
            });
          } else if (date === today) {
            cells.push({ sessionNumber: n, status: 'pending', title: `${name} • Not marked yet` });
          } else {
            cells.push({ sessionNumber: n, status: 'absent', title: `${name} • Absent` });
          }
        }

        return {
          date,
          cells,
          presentHours: rowPresent * HOURS_PER_SESSION,
          heldHours: rowHeld * HOURS_PER_SESSION,
        };
      });

    const presentHours = presentCount * HOURS_PER_SESSION;
    const absentHours = absentCount * HOURS_PER_SESSION;
    const totalHours = presentHours + absentHours;
    const rawPct = (presentHours / TARGET_HOURS) * 100;
    const remainingHours = Math.max(TARGET_HOURS - presentHours, 0);

    return {
      rows: dateRows,
      maxSessionNumber: max,
      stats: {
        presentCount,
        absentCount,
        pendingCount,
        presentHours,
        absentHours,
        totalHours,
        percentage: Math.min(Math.round(rawPct), 100),
        remainingHours,
        sessionsToGo: Math.ceil(remainingHours / HOURS_PER_SESSION),
        targetReached: presentHours >= TARGET_HOURS,
      },
    };
  }, [allSessions, attendanceRecords, today]);

  const filteredRows = useMemo(() => {
    let list = rows;
    if (searchDate) list = list.filter((r) => r.date === searchDate);
    if (rangeFilter === 'last7') {
      const from = daysAgo(7);
      list = list.filter((r) => r.date >= from);
    } else if (rangeFilter === 'last30') {
      const from = daysAgo(30);
      list = list.filter((r) => r.date >= from);
    }
    return list;
  }, [rows, searchDate, rangeFilter]);

  const tone = getProgressTone(stats.percentage);

  // ---------- Background ----------
  const Background = () => (
    <>
      <div className="fixed inset-0 bg-gradient-to-br from-[#0a0a0f] via-[#050508] to-[#000000]"></div>
      <div className="fixed top-0 left-0 w-full h-full bg-[radial-gradient(ellipse_at_top,rgba(147,51,234,0.08),transparent_50%)]"></div>
      <div className="fixed top-0 -left-40 w-[500px] h-[500px] bg-purple-500/12 rounded-full blur-[110px]"></div>
      <div className="fixed bottom-0 -right-40 w-[500px] h-[500px] bg-pink-500/12 rounded-full blur-[110px]"></div>
    </>
  );

  // ---------- Loading ----------
  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center relative overflow-hidden bg-[#000000]">
        <Background />
        <div className="relative z-10 text-center">
          <div className="w-12 h-12 border-4 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-white">Loading attendance...</p>
        </div>
      </div>
    );
  }

  // ---------- Error ----------
  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center relative overflow-hidden bg-[#000000] px-4">
        <Background />
        <div className="relative z-10 max-w-md w-full bg-white/5 backdrop-blur-xl border border-red-400/30 rounded-3xl p-8 text-center shadow-2xl">
          <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-red-500/20 flex items-center justify-center">
            <svg className="w-7 h-7 text-red-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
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

  // ---------- Page ----------
  return (
    <div className="min-h-screen relative overflow-hidden bg-[#000000]">
      <Background />
      <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300px] h-[300px] bg-indigo-500/8 rounded-full blur-[90px]"></div>

      <div className="relative z-10">
        {/* Header */}
        <header className="bg-white/5 backdrop-blur-xl border-b border-white/10 sticky top-0 z-50">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <Link
                href="/attendance/coordinator/dashboard"
                aria-label="Back to dashboard"
                className="w-10 h-10 flex-shrink-0 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center transition-colors"
              >
                <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
              </Link>
              <Image src="/klo2.svg" alt="Logo" width={44} height={44} className="drop-shadow-2xl flex-shrink-0" />
              <div className="min-w-0">
                <h1 className="text-lg sm:text-2xl font-bold bg-gradient-to-r from-white to-slate-200 bg-clip-text text-transparent truncate">
                  My Attendance
                </h1>
                <p className="text-[11px] sm:text-xs text-purple-400 font-medium truncate">
                  Year {currentYear || 'N/A'} • {coordinator.name}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 sm:gap-4 flex-shrink-0">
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
            {/* Progress toward 40 hours */}
            <div className={`bg-white/5 backdrop-blur-xl border ${tone.ring} rounded-3xl p-5 sm:p-8 shadow-2xl`}>
              <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-5">
                <div>
                  <p className="text-xs text-white/60 uppercase tracking-wider font-medium mb-1">
                    Attendance Progress
                  </p>
                  <div className="flex items-baseline gap-3">
                    <span className={`text-5xl sm:text-6xl font-bold ${tone.text}`}>{stats.percentage}%</span>
                    <span className="text-white/60 text-sm sm:text-base">
                      {stats.presentHours} / {TARGET_HOURS} hrs
                    </span>
                  </div>
                </div>
                <div className="sm:text-right">
                  {stats.targetReached ? (
                    <span className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-sm font-semibold">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                      </svg>
                      {TARGET_HOURS}-hour target reached
                    </span>
                  ) : (
                    <p className="text-sm text-white/80">
                      <span className="font-semibold text-white">{stats.remainingHours} hrs</span> to go
                      <span className="text-white/50">
                        {' '}• {stats.sessionsToGo} more session{stats.sessionsToGo === 1 ? '' : 's'}
                      </span>
                    </p>
                  )}
                </div>
              </div>

              <div
                className="w-full h-3 sm:h-4 bg-white/10 rounded-full overflow-hidden"
                role="progressbar"
                aria-valuenow={stats.percentage}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={`h-full bg-gradient-to-r ${tone.bar} rounded-full transition-all duration-700`}
                  style={{ width: `${stats.percentage}%` }}
                />
              </div>
              <p className="text-[11px] sm:text-xs text-white/50 mt-3">
                Each session attended adds {HOURS_PER_SESSION} hours. Percentage is out of a fixed {TARGET_HOURS} hours.
              </p>
            </div>

            {/* Hour cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
              {/* Present Hours */}
              <div className="bg-white/5 backdrop-blur-xl border border-emerald-500/30 rounded-2xl p-5 sm:p-6 shadow-2xl">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs text-emerald-300 uppercase tracking-wider font-medium">Present Hours</p>
                  <svg className="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <p className="text-3xl font-bold text-emerald-400 mb-1">
                  {stats.presentHours}
                  <span className="text-lg font-semibold ml-1">hrs</span>
                </p>
                <p className="text-xs text-white/60">
                  {stats.presentCount} session{stats.presentCount === 1 ? '' : 's'} attended
                </p>
              </div>

              {/* Absent Hours */}
              <div className="bg-white/5 backdrop-blur-xl border border-red-500/30 rounded-2xl p-5 sm:p-6 shadow-2xl">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs text-red-300 uppercase tracking-wider font-medium">Absent Hours</p>
                  <svg className="w-5 h-5 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <p className="text-3xl font-bold text-red-400 mb-1">
                  {stats.absentHours}
                  <span className="text-lg font-semibold ml-1">hrs</span>
                </p>
                <p className="text-xs text-white/60">
                  {stats.absentCount} session{stats.absentCount === 1 ? '' : 's'} missed
                </p>
              </div>

              {/* Total Hours */}
              <div className="bg-white/5 backdrop-blur-xl border border-blue-500/30 rounded-2xl p-5 sm:p-6 shadow-2xl">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs text-blue-300 uppercase tracking-wider font-medium">Total Hours</p>
                  <svg className="w-5 h-5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <p className="text-3xl font-bold text-blue-400 mb-1">
                  {stats.totalHours}
                  <span className="text-lg font-semibold ml-1">hrs</span>
                </p>
                <p className="text-xs text-white/60">
                  {stats.presentCount + stats.absentCount} sessions held
                  {stats.pendingCount > 0 && (
                    <span className="text-amber-300"> • {stats.pendingCount} pending today</span>
                  )}
                </p>
              </div>
            </div>

            {/* Filters */}
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-5 sm:p-6 shadow-2xl">
              <div className="flex flex-col md:flex-row gap-4">
                <div className="flex-1">
                  <label htmlFor="searchDate" className="block text-sm font-medium text-white mb-2">
                    Find a date
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="searchDate"
                      type="date"
                      value={searchDate}
                      max={today}
                      onChange={(e) => setSearchDate(e.target.value)}
                      className="flex-1 bg-white/5 border border-white/20 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-purple-500 [&::-webkit-calendar-picker-indicator]:invert"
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
                  <p className="block text-sm font-medium text-white mb-2">Date range</p>
                  <div className="flex gap-2">
                    {([
                      ['all', 'All', 'All'],
                      ['last7', 'Last 7 Days', '7d'],
                      ['last30', 'Last 30 Days', '30d'],
                    ] as const).map(([key, long, short]) => (
                      <button
                        key={key}
                        onClick={() => setRangeFilter(key)}
                        aria-pressed={rangeFilter === key}
                        className={`flex-1 px-4 py-3 rounded-xl text-sm font-medium transition-all ${
                          rangeFilter === key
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
              <div className="p-5 sm:p-6 border-b border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h3 className="text-lg sm:text-xl font-bold text-white">My Attendance Records</h3>
                  <p className="text-sm text-white/60 mt-1">Date-wise session history</p>
                </div>
                {/* Legend */}
                <div className="flex flex-wrap items-center gap-3 text-xs text-white/70">
                  <span className="flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold flex items-center justify-center">P</span>
                    Present (+{HOURS_PER_SESSION}h)
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-md bg-red-500/20 border border-red-500/40 text-red-300 text-[10px] font-bold flex items-center justify-center">A</span>
                    Absent
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-md bg-amber-500/15 border border-amber-400/40 text-amber-300 text-[10px] font-bold flex items-center justify-center">•</span>
                    Pending
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-5 h-5 text-white/40 flex items-center justify-center">–</span>
                    No session
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                {filteredRows.length === 0 ? (
                  <div className="p-12 text-center">
                    <svg className="w-16 h-16 text-white/30 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                    </svg>
                    <p className="text-white/60 text-lg">
                      {rows.length === 0 ? 'No sessions have been held yet' : 'No sessions match your filters'}
                    </p>
                    {rows.length > 0 && (
                      <button
                        onClick={() => {
                          setSearchDate('');
                          setRangeFilter('all');
                        }}
                        className="mt-4 px-4 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded-xl transition-all"
                      >
                        Clear filters
                      </button>
                    )}
                  </div>
                ) : (
                  <table className="w-full">
                    <thead className="bg-black/20 border-b border-white/10">
                      <tr>
                        <th className="px-4 sm:px-6 py-4 text-left text-sm font-semibold text-slate-200 sticky left-0 bg-[#0a0a0f] z-10">
                          Date
                        </th>
                        {Array.from({ length: maxSessionNumber }, (_, i) => i + 1).map((n) => (
                          <th key={n} className="px-3 sm:px-6 py-4 text-center text-sm font-semibold text-slate-200">
                            <span className="hidden sm:inline">Session {n}</span>
                            <span className="sm:hidden">S{n}</span>
                          </th>
                        ))}
                        <th className="px-4 sm:px-6 py-4 text-right text-sm font-semibold text-slate-200">Hours</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {filteredRows.map((row) => (
                        <tr key={row.date} className="hover:bg-white/5 transition-colors">
                          <td className="px-4 sm:px-6 py-4 font-medium sticky left-0 bg-[#0a0a0f] z-10">
                            <div className="text-sm text-white whitespace-nowrap flex items-center gap-2">
                              {formatDate(row.date)}
                              {row.date === today && (
                                <span className="px-1.5 py-0.5 text-[10px] rounded-md bg-purple-500/20 text-purple-200 border border-purple-400/30">
                                  Today
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-white/50 mt-0.5">{getDayName(row.date)}</div>
                          </td>

                          {row.cells.map((cell) => (
                            <td key={cell.sessionNumber} className="px-3 sm:px-6 py-4 text-center">
                              {cell.status === 'none' && (
                                <span title={cell.title} className="inline-flex items-center justify-center w-10 h-10 text-white/30 text-2xl font-light">
                                  –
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
                                <span title={cell.title} className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-300 font-bold text-lg">
                                  •
                                </span>
                              )}
                            </td>
                          ))}

                          <td className="px-4 sm:px-6 py-4 text-right whitespace-nowrap">
                            <span className="text-sm font-semibold text-emerald-300">{row.presentHours}</span>
                            <span className="text-sm text-white/50"> / {row.heldHours} hrs</span>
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
