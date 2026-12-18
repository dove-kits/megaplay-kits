'use client';

import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { getAppSettings } from '@/lib/services/settingsService';
import { isAttendanceFaculty } from '@/lib/services/attendanceFacultyService';
import { getSessionsByDate, getLocalDateString } from '@/lib/services/sessionService';
import { getAttendanceByDate } from '@/lib/services/attendanceService';
import {
  CATEGORY_LABELS,
  DayData,
  ExportCategory,
  countByDate,
  datesBetween,
  downloadCategoryWorkbook,
  formatDay,
} from '@/lib/utils/customExport';

const MAX_DAYS = 62;
const CATEGORIES: ExportCategory[] = ['od', 'lab', 'scholarship'];

const CATEGORY_STYLES: Record<ExportCategory, string> = {
  od: 'bg-blue-500/20 hover:bg-blue-500/30 border-blue-400/40 text-blue-100',
  lab: 'bg-purple-500/20 hover:bg-purple-500/30 border-purple-400/40 text-purple-100',
  scholarship: 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/40 text-amber-100',
};

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return getLocalDateString(d);
};

export default function CustomExportPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [pageLoading, setPageLoading] = useState(true);
  const [currentYear, setCurrentYear] = useState<string | null>(null);

  const [from, setFrom] = useState(daysAgo(6));
  const [to, setTo] = useState(getLocalDateString());

  const [days, setDays] = useState<DayData[] | null>(null);
  const [loadedRange, setLoadedRange] = useState<{ from: string; to: string } | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState<ExportCategory | 'all' | ''>('');

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push('/login');
      return;
    }
    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, authLoading]);

  const init = async () => {
    try {
      setPageLoading(true);
      const settings = await getAppSettings();
      if (!settings?.currentYear) {
        alert('No active year configured.');
        router.push('/login');
        return;
      }
      setCurrentYear(settings.currentYear);

      const isAdmin = await isAttendanceFaculty(user?.email || '', settings.currentYear);
      if (!isAdmin) {
        alert('Access denied. You are not part of the attendance team.');
        router.push('/login');
        return;
      }
    } catch (err) {
      console.error('Failed to load page:', err);
      setError('Failed to load the page. Please refresh.');
    } finally {
      setPageLoading(false);
    }
  };

  const rangeDates = useMemo(() => (from && to && from <= to ? datesBetween(from, to, MAX_DAYS + 1) : []), [from, to]);
  const rangeError =
    !from || !to
      ? 'Pick a start and end date'
      : from > to
        ? 'Start date must be on or before the end date'
        : rangeDates.length > MAX_DAYS
          ? `Pick at most ${MAX_DAYS} days`
          : '';

  // Reads only the chosen dates: ~1 read per attendance record on those days + the sessions of those days
  const handleLoad = async () => {
    if (!currentYear || rangeError) return;
    setLoadingData(true);
    setError('');
    try {
      const loaded = await Promise.all(
        rangeDates.map(async (date) => {
          const [records, sessions] = await Promise.all([
            getAttendanceByDate(currentYear, date),
            getSessionsByDate(currentYear, date),
          ]);
          return { date, records, sessions } as DayData;
        })
      );
      setDays(loaded);
      setLoadedRange({ from, to });
    } catch (err) {
      console.error('Failed to load attendance:', err);
      setError('Could not load attendance for these dates. Check your connection and try again.');
    } finally {
      setLoadingData(false);
    }
  };

  const counts = useMemo(() => {
    if (!days) return null;
    const out = {} as Record<ExportCategory, Record<string, number>>;
    CATEGORIES.forEach((c) => (out[c] = countByDate(days, c)));
    return out;
  }, [days]);

  const totals = useMemo(() => {
    const t = { od: 0, lab: 0, scholarship: 0 } as Record<ExportCategory, number>;
    if (counts) CATEGORIES.forEach((c) => (t[c] = Object.values(counts[c]).reduce((a, b) => a + b, 0)));
    return t;
  }, [counts]);

  const stale = !!loadedRange && (loadedRange.from !== from || loadedRange.to !== to);

  const exportOne = async (category: ExportCategory) => {
    if (!days || !loadedRange) return;
    await downloadCategoryWorkbook(
      category,
      days,
      `Year ${currentYear}`,
      `${CATEGORY_LABELS[category].toLowerCase()}_attendance_${loadedRange.from}_to_${loadedRange.to}`
    );
  };

  const handleExport = async (category: ExportCategory) => {
    setExporting(category);
    try {
      await exportOne(category);
    } catch (err) {
      console.error('Export failed:', err);
      alert('Export failed. Please try again.');
    } finally {
      setExporting('');
    }
  };

  const handleExportAll = async () => {
    setExporting('all');
    try {
      for (const c of CATEGORIES) {
        await exportOne(c);
        // Small gap so the browser accepts several downloads in a row
        await new Promise((r) => setTimeout(r, 600));
      }
    } catch (err) {
      console.error('Export failed:', err);
      alert('Export failed. Please try again.');
    } finally {
      setExporting('');
    }
  };

  if (authLoading || pageLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#000000] text-white">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p>Loading...</p>
        </div>
      </div>
    );
  }

  const inputClass =
    'w-full bg-white/5 border border-white/20 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-purple-500 [color-scheme:dark]';

  return (
    <div className="min-h-screen relative overflow-hidden bg-[#000000]">
      {/* Background System */}
      <div className="fixed inset-0 bg-gradient-to-br from-[#0a0a0f] via-[#050508] to-[#000000]"></div>
      <div className="fixed top-0 left-0 w-full h-full bg-[radial-gradient(ellipse_at_top,rgba(147,51,234,0.08),transparent_50%)]"></div>
      <div className="fixed top-0 -left-40 w-[500px] h-[500px] bg-purple-500/12 rounded-full blur-[110px]"></div>
      <div className="fixed bottom-0 -right-40 w-[500px] h-[500px] bg-pink-500/12 rounded-full blur-[110px]"></div>

      <div className="relative z-10">
        {/* Header */}
        <header className="bg-white/5 backdrop-blur-xl border-b border-white/10 sticky top-0 z-50">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 sm:py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
                <button
                  onClick={() => router.push('/attendance/admin')}
                  aria-label="Back"
                  className="w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center transition-colors flex-shrink-0"
                >
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                  </svg>
                </button>
                <Image src="/klo2.svg" alt="Logo" width={40} height={40} className="drop-shadow-2xl sm:w-[50px] sm:h-[50px] flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <h1 className="text-base sm:text-xl md:text-2xl font-bold bg-gradient-to-r from-white to-slate-200 bg-clip-text text-transparent truncate">
                    Custom Export
                  </h1>
                  <p className="text-[10px] sm:text-xs text-purple-400 font-medium">Year {currentYear || 'N/A'}</p>
                </div>
              </div>
              <div className="text-right hidden md:block flex-shrink-0">
                <p className="text-sm text-white/80 max-w-[200px] truncate">{user?.email}</p>
              </div>
            </div>
          </div>
        </header>

        <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6 animate-[fadeInUp_0.7s_ease-out]">
          {/* What you get */}
          <div className="bg-purple-500/10 border border-purple-400/20 rounded-3xl p-5 sm:p-6">
            <p className="text-sm text-purple-100/90">
              One Excel file per category (OD, Lab, Scholarship). Inside each file: a <strong>Summary</strong> tab, then{' '}
              <strong>one tab per day</strong>. Each day tab lists that day&apos;s students <strong>session by session</strong>,
              with Name, Register Number, Department, Date and Session, sorted by department.
            </p>
          </div>

          {error && (
            <div className="px-4 py-3 rounded-2xl bg-red-500/10 border border-red-400/40 text-red-100 text-sm">{error}</div>
          )}

          {/* Date range */}
          <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-5 sm:p-8 shadow-2xl space-y-4">
            <h2 className="text-lg sm:text-xl font-semibold text-white">1. Choose dates</h2>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="from" className="block text-sm font-medium text-white mb-2">From</label>
                <input id="from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={inputClass} />
              </div>
              <div>
                <label htmlFor="to" className="block text-sm font-medium text-white mb-2">To</label>
                <input id="to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={inputClass} />
              </div>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className={`text-xs ${rangeError ? 'text-red-300' : 'text-white/50'}`}>
                {rangeError || `${rangeDates.length} day${rangeDates.length === 1 ? '' : 's'} • reads only the attendance on these dates`}
              </p>
              <button
                onClick={handleLoad}
                disabled={!!rangeError || loadingData}
                className="px-5 py-3 bg-gradient-to-r from-purple-500 to-pink-600 hover:from-purple-600 hover:to-pink-700 text-white font-semibold rounded-2xl shadow-lg transition-all disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {loadingData && <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>}
                {loadingData ? 'Loading...' : days ? 'Reload' : 'Load attendance'}
              </button>
            </div>
          </div>

          {days && counts && loadedRange && (
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl overflow-hidden shadow-2xl">
              <div className="p-5 sm:p-6 border-b border-white/10">
                <h2 className="text-lg sm:text-xl font-semibold text-white">2. Download</h2>
                <p className="text-xs sm:text-sm text-white/60 mt-1">
                  {formatDay(loadedRange.from)} to {formatDay(loadedRange.to)}
                </p>
                {stale && (
                  <p className="text-xs text-amber-300 mt-2">
                    The dates above changed. Click Reload to export the new range; downloads still use the loaded range.
                  </p>
                )}
              </div>

              {/* Counts per day */}
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-black/20 border-b border-white/10">
                    <tr>
                      <th className="text-left text-xs sm:text-sm font-semibold text-slate-200 py-3 px-4">Date</th>
                      {CATEGORIES.map((c) => (
                        <th key={c} className="text-right text-xs sm:text-sm font-semibold text-slate-200 py-3 px-4">{CATEGORY_LABELS[c]}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {days.map((d) => (
                      <tr key={d.date} className="hover:bg-white/5">
                        <td className="py-2.5 px-4 text-xs sm:text-sm text-white whitespace-nowrap">
                          {formatDay(d.date)}
                          <span className="text-white/40 ml-2">
                            {new Date(`${d.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short' })}
                          </span>
                          {d.sessions.length === 0 && <span className="text-white/40 ml-2">• no sessions</span>}
                        </td>
                        {CATEGORIES.map((c) => (
                          <td key={c} className="py-2.5 px-4 text-xs sm:text-sm text-right text-white/80">{counts[c][d.date] || 0}</td>
                        ))}
                      </tr>
                    ))}
                    <tr className="bg-black/20">
                      <td className="py-3 px-4 text-xs sm:text-sm font-semibold text-white">Total</td>
                      {CATEGORIES.map((c) => (
                        <td key={c} className="py-3 px-4 text-xs sm:text-sm text-right font-semibold text-white">{totals[c]}</td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Buttons */}
              <div className="p-5 sm:p-6 border-t border-white/10 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {CATEGORIES.map((c) => (
                    <button
                      key={c}
                      onClick={() => handleExport(c)}
                      disabled={exporting !== ''}
                      className={`px-4 py-3 border text-sm font-semibold rounded-2xl transition-all disabled:opacity-40 flex items-center justify-center gap-2 ${CATEGORY_STYLES[c]}`}
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                      {exporting === c ? 'Preparing...' : `${CATEGORY_LABELS[c]} Excel (${totals[c]})`}
                    </button>
                  ))}
                </div>
                <button
                  onClick={handleExportAll}
                  disabled={exporting !== ''}
                  className="w-full px-4 py-3 bg-white/5 hover:bg-white/10 border border-white/20 text-white text-sm font-semibold rounded-2xl transition-all disabled:opacity-40"
                >
                  {exporting === 'all' ? 'Preparing 3 files...' : 'Download all 3 files'}
                </button>
                <p className="text-[11px] text-white/40 text-center">
                  If the browser asks, allow this site to download multiple files.
                </p>
              </div>
            </div>
          )}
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
