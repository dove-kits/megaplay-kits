'use client';

import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { getAppSettings } from '@/lib/services/settingsService';
import { isAttendanceFaculty } from '@/lib/services/attendanceFacultyService';
import { getLocalDateString, NON_ACADEMIC_TARGET_HOURS } from '@/lib/services/sessionService';
import {
  loadReportData,
  computeReportRows,
  filterReportRows,
  describeFilters,
  METRIC_LABELS,
  ReportData,
  ReportFilters,
  ReportMetric,
  StudentReportRow,
} from '@/lib/services/studentReportService';
import { downloadExcel, downloadPdf } from '@/lib/utils/exportStudents';

const PREVIEW_LIMIT = 50;

const fmt = (n: number) => (Number.isInteger(n) ? `${n}` : `${parseFloat(n.toFixed(2))}`);

const QUICK_VALUES: Record<ReportMetric, number[]> = {
  nonAcademicHours: [10, 20, 30, 40],
  presentHours: [20, 40, 60, 80],
  nonAcademicPct: [25, 50, 75, 100],
  overallPct: [50, 60, 75, 90],
};

export default function ExportStudentsPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [pageLoading, setPageLoading] = useState(true);
  const [currentYear, setCurrentYear] = useState<string | null>(null);

  // Data (loaded once on demand, then filtered in memory)
  const [data, setData] = useState<ReportData | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState('');

  // Filters
  const [metric, setMetric] = useState<ReportMetric>('nonAcademicHours');
  const [operator, setOperator] = useState<'gte' | 'lt'>('gte');
  const [valueText, setValueText] = useState('30');
  const [committee, setCommittee] = useState('');
  const [category, setCategory] = useState<'' | 'normal' | 'scholarship'>('');
  const [department, setDepartment] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [includeHours, setIncludeHours] = useState(false);

  const [exporting, setExporting] = useState<'' | 'excel' | 'pdf'>('');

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

  const handleLoadData = async () => {
    if (!currentYear) return;
    setLoadingData(true);
    setError('');
    try {
      setData(await loadReportData(currentYear));
    } catch (err) {
      console.error('Failed to load report data:', err);
      setError('Could not load student data. Check your connection and try again.');
    } finally {
      setLoadingData(false);
    }
  };

  // Hours per student (recomputed only when the data or date range changes)
  const allRows: StudentReportRow[] = useMemo(
    () => (data ? computeReportRows(data, { from: from || undefined, to: to || undefined }) : []),
    [data, from, to]
  );

  const filters: ReportFilters = useMemo(() => {
    const v = valueText.trim() === '' ? null : Number(valueText);
    return {
      metric,
      operator,
      value: v !== null && Number.isFinite(v) ? v : null,
      committee,
      category,
      department,
    };
  }, [metric, operator, valueText, committee, category, department]);

  const results = useMemo(() => filterReportRows(allRows, filters), [allRows, filters]);

  // Dropdown options from the loaded data
  const committeeOptions = useMemo(() => {
    const map = new Map<string, string>();
    allRows.forEach((r) => r.committeeKey && map.set(r.committeeKey, r.committee));
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [allRows]);

  const departmentOptions = useMemo(
    () => Array.from(new Set(allRows.map((r) => r.department).filter(Boolean))).sort(),
    [allRows]
  );

  const committeeName = committeeOptions.find(([k]) => k === committee)?.[1];
  const summary = describeFilters(filters, { from, to, committeeName });
  const unit = METRIC_LABELS[metric].unit;

  const fileBase = () => {
    const parts = ['students'];
    if (filters.value !== null) {
      const short = { nonAcademicHours: 'nonacademic', presentHours: 'present', nonAcademicPct: 'nonacademic-pct', overallPct: 'overall-pct' }[metric];
      parts.push(`${short}-${operator === 'gte' ? `${filters.value}plus` : `under${filters.value}`}`);
    }
    if (committee) parts.push(committee.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    parts.push(getLocalDateString());
    return parts.join('_');
  };

  const handleExport = async (kind: 'excel' | 'pdf') => {
    if (results.length === 0) return;
    setExporting(kind);
    try {
      const opts = {
        title: `Student List – Year ${currentYear}`,
        filterSummary: summary,
        includeHours,
        fileBase: fileBase(),
      };
      if (kind === 'excel') await downloadExcel(results, opts);
      else await downloadPdf(results, opts);
    } catch (err) {
      console.error('Export failed:', err);
      alert('Export failed. Please try again.');
    } finally {
      setExporting('');
    }
  };

  const resetFilters = () => {
    setMetric('nonAcademicHours');
    setOperator('gte');
    setValueText('');
    setCommittee('');
    setCategory('');
    setDepartment('');
    setFrom('');
    setTo('');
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

  const selectClass =
    'w-full bg-white/5 border border-white/20 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-purple-500 [&>option]:bg-slate-800 [&>option]:text-white';
  const inputClass =
    'w-full bg-white/5 border border-white/20 rounded-2xl px-4 py-3 text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-purple-500 [color-scheme:dark]';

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
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 sm:py-4">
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
                    Export Students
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

        <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6 animate-[fadeInUp_0.7s_ease-out]">
          {error && (
            <div className="px-4 py-3 rounded-2xl bg-red-500/10 border border-red-400/40 text-red-100 text-sm">{error}</div>
          )}

          {/* Step 1: load data */}
          <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-5 sm:p-6 shadow-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-white">
                {data ? 'Student data loaded' : '1. Load student data'}
              </h2>
              <p className="text-sm text-white/60 mt-1">
                {data
                  ? `${data.students.length} approved students • ${data.attendance.length} attendance records • loaded at ${data.loadedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
                  : 'Reads every attendance record of the year once. After that, changing filters is instant and free.'}
              </p>
            </div>
            <button
              onClick={handleLoadData}
              disabled={loadingData}
              className="px-5 py-3 bg-gradient-to-r from-purple-500 to-pink-600 hover:from-purple-600 hover:to-pink-700 text-white font-semibold rounded-2xl shadow-lg transition-all disabled:opacity-50 whitespace-nowrap flex items-center justify-center gap-2"
            >
              {loadingData && <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>}
              {loadingData ? 'Loading...' : data ? 'Reload data' : 'Load data'}
            </button>
          </div>

          {data && (
            <>
              {/* Step 2: filters */}
              <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-5 sm:p-8 shadow-2xl space-y-6">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-lg sm:text-xl font-semibold text-white">2. Filters</h2>
                  <button onClick={resetFilters} className="text-sm text-white/60 hover:text-white transition-colors">
                    Clear all
                  </button>
                </div>

                {/* Threshold */}
                <div>
                  <p className="text-sm font-medium text-white mb-2">Hours / percentage threshold</p>
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_160px] gap-3">
                    <select value={metric} onChange={(e) => setMetric(e.target.value as ReportMetric)} className={selectClass} aria-label="Measure">
                      {(Object.keys(METRIC_LABELS) as ReportMetric[]).map((m) => (
                        <option key={m} value={m}>
                          {METRIC_LABELS[m].label}
                        </option>
                      ))}
                    </select>
                    <select value={operator} onChange={(e) => setOperator(e.target.value as 'gte' | 'lt')} className={selectClass} aria-label="Condition">
                      <option value="gte">at least (≥)</option>
                      <option value="lt">less than (&lt;)</option>
                    </select>
                    <div className="relative">
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.5"
                        value={valueText}
                        onChange={(e) => setValueText(e.target.value)}
                        placeholder="Any"
                        aria-label="Threshold value"
                        className={`${inputClass} pr-12`}
                      />
                      <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm text-white/50 pointer-events-none">{unit}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 mt-3">
                    {QUICK_VALUES[metric].map((v) => (
                      <button
                        key={v}
                        onClick={() => {
                          setOperator('gte');
                          setValueText(String(v));
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-all ${
                          operator === 'gte' && valueText === String(v)
                            ? 'bg-purple-500/25 border-purple-400/60 text-purple-100'
                            : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                        }`}
                      >
                        {v}+ {unit}
                      </button>
                    ))}
                    <button
                      onClick={() => setValueText('')}
                      className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-all ${
                        valueText === '' ? 'bg-purple-500/25 border-purple-400/60 text-purple-100' : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                      }`}
                    >
                      No threshold
                    </button>
                  </div>
                  {metric === 'nonAcademicPct' && (
                    <p className="text-xs text-white/50 mt-2">Non-academic % is out of {NON_ACADEMIC_TARGET_HOURS} hours.</p>
                  )}
                </div>

                {/* Other filters */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="f-committee" className="block text-sm font-medium text-white mb-2">Committee</label>
                    <select id="f-committee" value={committee} onChange={(e) => setCommittee(e.target.value)} className={selectClass}>
                      <option value="">All committees</option>
                      {committeeOptions.map(([key, name]) => (
                        <option key={key} value={key}>{name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="f-category" className="block text-sm font-medium text-white mb-2">Category</label>
                    <select id="f-category" value={category} onChange={(e) => setCategory(e.target.value as '' | 'normal' | 'scholarship')} className={selectClass}>
                      <option value="">All</option>
                      <option value="normal">OD</option>
                      <option value="scholarship">Scholarship</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="f-dept" className="block text-sm font-medium text-white mb-2">Department</label>
                    <select id="f-dept" value={department} onChange={(e) => setDepartment(e.target.value)} className={selectClass}>
                      <option value="">All departments</option>
                      {departmentOptions.map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Date range */}
                <div>
                  <p className="text-sm font-medium text-white mb-2">
                    Count hours from sessions between <span className="text-white/40 font-normal">(optional)</span>
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From date" className={inputClass} />
                    <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" className={inputClass} />
                  </div>
                  <p className="text-xs text-white/50 mt-2">Leave empty to count the whole year so far.</p>
                </div>

                <label className="flex items-center gap-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeHours}
                    onChange={(e) => setIncludeHours(e.target.checked)}
                    className="w-5 h-5 rounded accent-purple-500"
                  />
                  <span className="text-sm text-white">
                    Also include hours and % columns in the export
                    <span className="block text-xs text-white/50">Off = only Name, URK and Committee</span>
                  </span>
                </label>
              </div>

              {/* Step 3: results + export */}
              <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl overflow-hidden shadow-2xl">
                <div className="p-5 sm:p-6 border-b border-white/10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="text-lg sm:text-xl font-semibold text-white">
                      3. Results <span className="text-purple-300">({results.length})</span>
                    </h2>
                    <p className="text-xs sm:text-sm text-white/60 mt-1 break-words">{summary}</p>
                  </div>
                  <div className="flex gap-2 flex-shrink-0">
                    <button
                      onClick={() => handleExport('excel')}
                      disabled={results.length === 0 || exporting !== ''}
                      className="flex-1 lg:flex-none px-4 py-2.5 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-100 text-sm font-semibold rounded-xl transition-all disabled:opacity-40 flex items-center justify-center gap-2"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                      {exporting === 'excel' ? 'Preparing...' : 'Excel'}
                    </button>
                    <button
                      onClick={() => handleExport('pdf')}
                      disabled={results.length === 0 || exporting !== ''}
                      className="flex-1 lg:flex-none px-4 py-2.5 bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 text-red-100 text-sm font-semibold rounded-xl transition-all disabled:opacity-40 flex items-center justify-center gap-2"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                      {exporting === 'pdf' ? 'Preparing...' : 'PDF'}
                    </button>
                  </div>
                </div>

                {results.length === 0 ? (
                  <div className="p-10 text-center">
                    <p className="text-white/60">No students match these filters.</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead className="bg-black/20 border-b border-white/10">
                        <tr>
                          <th className="text-left text-xs sm:text-sm font-semibold text-slate-200 py-3 px-3 sm:px-4 w-12">#</th>
                          <th className="text-left text-xs sm:text-sm font-semibold text-slate-200 py-3 px-3 sm:px-4">Name</th>
                          <th className="text-left text-xs sm:text-sm font-semibold text-slate-200 py-3 px-3 sm:px-4">URK</th>
                          <th className="text-left text-xs sm:text-sm font-semibold text-slate-200 py-3 px-3 sm:px-4 hidden sm:table-cell">Committee</th>
                          <th className="text-right text-xs sm:text-sm font-semibold text-slate-200 py-3 px-3 sm:px-4 whitespace-nowrap">
                            {METRIC_LABELS[metric].label.replace(/ \(.*\)$/, '')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        {results.slice(0, PREVIEW_LIMIT).map((r, i) => (
                          <tr key={r.regno} className="hover:bg-white/5 transition-colors">
                            <td className="py-3 px-3 sm:px-4 text-xs sm:text-sm text-white/50">{i + 1}</td>
                            <td className="py-3 px-3 sm:px-4 text-xs sm:text-sm text-white font-medium">
                              {r.name}
                              <span className="block sm:hidden text-[11px] text-white/50 font-normal">{r.committee}</span>
                            </td>
                            <td className="py-3 px-3 sm:px-4 text-xs sm:text-sm font-mono text-purple-300">{r.regno}</td>
                            <td className="py-3 px-3 sm:px-4 text-xs sm:text-sm text-white/80 hidden sm:table-cell">{r.committee}</td>
                            <td className="py-3 px-3 sm:px-4 text-xs sm:text-sm text-right text-white whitespace-nowrap">
                              {fmt(r[metric])} {unit}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {results.length > PREVIEW_LIMIT && (
                      <p className="p-4 text-center text-xs sm:text-sm text-white/50 border-t border-white/10">
                        Showing the first {PREVIEW_LIMIT} of {results.length}. The export includes all {results.length}.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </>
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
