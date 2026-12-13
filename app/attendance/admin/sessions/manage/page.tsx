'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '../../../../../context/AuthContext';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { getAppSettings } from '@/lib/services/settingsService';
import { isAttendanceFaculty } from '@/lib/services/attendanceFacultyService';
import {
  getAllSessions,
  Session,
  updateSessionName,
  updateSessionTimes,
  deleteSession,
  cancelSession,
  reactivateSession,
  checkSessionAttendance,
  createSingleSession,
  rebuildSessionsSummary,
  getSessionsSummaryWithTimes,
  setNonAcademicDay,
  NonAcademicDaysMap,
  getSessionHoursBreakdown,
  isValidTimeRange,
  endsNextDay,
  formatTimeRange,
  TIME_RANGE_ERROR,
  formatHours,
} from '@/lib/services/sessionService';

export default function ManageSessionsPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [currentYear, setCurrentYear] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const [onlyMissingTimes, setOnlyMissingTimes] = useState(false);

  // Dates marked as fully non-academic (stored in the summary doc)
  const [nonAcademicDays, setNonAcademicDays] = useState<NonAcademicDaysMap>({});
  const [togglingDate, setTogglingDate] = useState<string | null>(null);

  // Edit states
  const [editingSession, setEditingSession] = useState<string | null>(null);
  const [editedName, setEditedName] = useState('');
  const [editedStart, setEditedStart] = useState('');
  const [editedEnd, setEditedEnd] = useState('');
  const [processingSession, setProcessingSession] = useState<string | null>(null);

  // Add session states
  const [addingToDate, setAddingToDate] = useState<string | null>(null);
  const [newSessionName, setNewSessionName] = useState('');
  const [newStart, setNewStart] = useState('');
  const [newEnd, setNewEnd] = useState('');
  const [addingSession, setAddingSession] = useState(false);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push('/login');
      return;
    }
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, authLoading]);

  const loadData = async () => {
    try {
      setLoading(true);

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

      await loadSessions(settings.currentYear);
    } catch (error) {
      console.error('Failed to load data:', error);
      alert('Failed to load sessions management page.');
    } finally {
      setLoading(false);
    }
  };

  const loadSessions = async (year: string, force = false) => {
    try {
      const [allSessions, summary] = await Promise.all([
        getAllSessions(year, force),
        getSessionsSummaryWithTimes(year, force),
      ]);
      setSessions(allSessions);
      setNonAcademicDays(summary.nonAcademicDays || {});
    } catch (error) {
      console.error('Failed to load sessions:', error);
    }
  };

  // Bypass the 5-minute cache (e.g. after another admin made changes)
  const handleRefresh = async () => {
    if (!currentYear) return;
    setRefreshing(true);
    await loadSessions(currentYear, true);
    setRefreshing(false);
  };

  // Rebuild the summary doc from all session docs
  const handleSyncSummary = async () => {
    if (!currentYear) return;
    const ok = confirm(
      `Sync the sessions summary for ${currentYear}?\n\nThis reads every session once and rewrites the summary students use. Run it once for old years or if student totals look wrong.`
    );
    if (!ok) return;

    setSyncing(true);
    try {
      await rebuildSessionsSummary(currentYear);
      await loadSessions(currentYear, true);
      alert('Summary synced successfully!');
    } catch (error) {
      console.error('Failed to sync summary:', error);
      alert('Failed to sync summary. Please try again.');
    } finally {
      setSyncing(false);
    }
  };

  // Switch a whole date between academic (default) and non-academic
  const handleToggleNonAcademicDay = async (date: string) => {
    if (!currentYear) return;
    const next = !nonAcademicDays[date];

    setTogglingDate(date);
    try {
      await setNonAcademicDay(currentYear, date, next);
      setNonAcademicDays((prev) => {
        const copy = { ...prev };
        if (next) copy[date] = true;
        else delete copy[date];
        return copy;
      });
    } catch (error) {
      console.error('Failed to update non-academic day:', error);
      alert('Failed to update the day. Please try again.');
    } finally {
      setTogglingDate(null);
    }
  };

  const isNonAcadDay = (date: string) => nonAcademicDays[date] === true;
  const hasTimes = (s: Session) => getSessionHoursBreakdown(s).hasTimes;
  const missingTimesCount = sessions.filter((s) => s.status !== 'cancelled' && !hasTimes(s)).length;

  const visibleSessions = onlyMissingTimes
    ? sessions.filter((s) => s.status !== 'cancelled' && !hasTimes(s))
    : sessions;

  const sessionsByDate = visibleSessions.reduce((acc, session) => {
    if (!acc[session.date]) acc[session.date] = [];
    acc[session.date].push(session);
    return acc;
  }, {} as Record<string, Session[]>);

  // Next session number for a date (from ALL sessions, not just the filtered ones)
  const getNextSessionNumber = (date: string) =>
    Math.max(0, ...sessions.filter((s) => s.date === date).map((s) => s.sessionNumber || 0)) + 1;

  const hint = (s: Session) => ({ date: s.date, sessionNumber: s.sessionNumber });

  // ---------- Edit ----------

  const handleEditStart = (session: Session) => {
    setEditingSession(session.sessionId);
    setEditedName(session.name);
    setEditedStart(session.startTime || '');
    setEditedEnd(session.endTime || '');
  };

  const handleEditCancel = () => {
    setEditingSession(null);
    setEditedName('');
    setEditedStart('');
    setEditedEnd('');
  };

  const handleEditSave = async (session: Session) => {
    if (!currentYear) return;

    const trimmed = editedName.trim();
    if (!trimmed) {
      alert('Session name cannot be empty');
      return;
    }
    if (!editedStart || !editedEnd) {
      alert('Please enter a start and end time');
      return;
    }
    if (!isValidTimeRange(editedStart, editedEnd)) {
      alert(TIME_RANGE_ERROR);
      return;
    }

    const nameChanged = trimmed !== session.name;
    const timesChanged = editedStart !== session.startTime || editedEnd !== session.endTime;

    if (!nameChanged && !timesChanged) {
      handleEditCancel();
      return;
    }

    setProcessingSession(session.sessionId);
    try {
      if (nameChanged) {
        await updateSessionName(currentYear, session.sessionId, trimmed);
      }
      if (timesChanged) {
        await updateSessionTimes(currentYear, session.sessionId, editedStart, editedEnd, hint(session));
      }

      setSessions((prev) =>
        prev.map((s) =>
          s.sessionId === session.sessionId
            ? { ...s, name: trimmed, startTime: editedStart, endTime: editedEnd }
            : s
        )
      );
      handleEditCancel();
    } catch (error) {
      console.error('Failed to update session:', error);
      alert('Failed to update session. Please try again.');
    } finally {
      setProcessingSession(null);
    }
  };

  // ---------- Delete ----------

  const handleDelete = async (session: Session) => {
    if (!currentYear) return;

    setProcessingSession(session.sessionId);
    try {
      const { hasAttendance, count } = await checkSessionAttendance(currentYear, session.sessionId);

      let deleteAttendance = false;
      if (hasAttendance) {
        deleteAttendance = confirm(
          `This session has ${count} attendance record(s). Do you want to delete them too?\n\nClick OK to delete everything, or Cancel to delete only the session.`
        );

        if (!deleteAttendance) {
          const confirmSessionOnly = confirm('Delete session only? Attendance records will remain.');
          if (!confirmSessionOnly) return;
        }
      } else {
        const confirmDelete = confirm(`Delete "${session.name}"?\n\nThis action cannot be undone.`);
        if (!confirmDelete) return;
      }

      await deleteSession(currentYear, session.sessionId, deleteAttendance, hint(session));
      setSessions((prev) => prev.filter((s) => s.sessionId !== session.sessionId));
      alert('Session deleted successfully!');
    } catch (error) {
      console.error('Failed to delete session:', error);
      alert('Failed to delete session. Please try again.');
    } finally {
      setProcessingSession(null);
    }
  };

  // ---------- Cancel / Reactivate ----------

  const handleStatusToggle = async (session: Session) => {
    if (!currentYear) return;

    setProcessingSession(session.sessionId);
    try {
      let nextStatus: Session['status'];
      if (session.status === 'cancelled') {
        await reactivateSession(currentYear, session.sessionId, hint(session));
        nextStatus = 'active';
      } else {
        await cancelSession(currentYear, session.sessionId, hint(session));
        nextStatus = 'cancelled';
      }
      setSessions((prev) =>
        prev.map((s) => (s.sessionId === session.sessionId ? { ...s, status: nextStatus } : s))
      );
    } catch (error) {
      console.error('Failed to update session status:', error);
      alert('Failed to update session status. Please try again.');
    } finally {
      setProcessingSession(null);
    }
  };

  // ---------- Add ----------

  const handleAddSessionStart = (date: string) => {
    setAddingToDate(date);
    setNewSessionName(`New Session ${getNextSessionNumber(date)}`);
    // Pre-fill start with the latest end time on that date
    const lastEnd = sessions
      .filter((s) => s.date === date && s.endTime)
      .map((s) => s.endTime!)
      .sort()
      .pop();
    setNewStart(lastEnd || '');
    setNewEnd('');
  };

  const handleAddSessionCancel = () => {
    setAddingToDate(null);
    setNewSessionName('');
    setNewStart('');
    setNewEnd('');
  };

  const handleAddSessionSave = async () => {
    if (!currentYear || !addingToDate || !user?.email) return;

    if (!isValidTimeRange(newStart, newEnd)) {
      alert(`Please enter a start and end time. ${TIME_RANGE_ERROR}`);
      return;
    }

    setAddingSession(true);
    try {
      const nextSessionNumber = getNextSessionNumber(addingToDate);
      const sessionName = newSessionName.trim() || `New Session ${nextSessionNumber}`;

      const created = await createSingleSession(
        currentYear,
        addingToDate,
        nextSessionNumber,
        sessionName,
        user.email,
        newStart,
        newEnd
      );

      setSessions((prev) => [...prev, created]);
      handleAddSessionCancel();
    } catch (error) {
      console.error('Failed to add session:', error);
      alert('Failed to add session. Please try again.');
    } finally {
      setAddingSession(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'active':
        return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
      case 'completed':
        return 'bg-blue-500/20 text-blue-300 border-blue-500/30';
      case 'cancelled':
        return 'bg-red-500/20 text-red-300 border-red-500/30';
      default:
        return 'bg-gray-500/20 text-gray-300 border-gray-500/30';
    }
  };

  const timeInputClass = (invalid: boolean, accent = 'border-white/20') =>
    `w-full bg-white/5 border rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 [color-scheme:dark] ${
      invalid ? 'border-red-400/60' : accent
    }`;

  // Small line under the time inputs showing the computed hours
  const HoursPreview = ({ start, end, date }: { start: string; end: string; date: string }) => {
    if (!start || !end) return <p className="text-[11px] text-white/50">Enter start and end time</p>;
    if (!isValidTimeRange(start, end)) return <p className="text-[11px] text-red-300">{TIME_RANGE_ERROR}</p>;
    const h = getSessionHoursBreakdown({ startTime: start, endTime: end }, isNonAcadDay(date));
    return (
      <p className="text-[11px] text-white/60">
        {formatHours(h.total)} hrs
        {endsNextDay(start, end) && <span className="text-sky-300"> • ends next day</span>}
        {h.nonAcademic > 0 && <span className="text-amber-300"> • {formatHours(h.nonAcademic)} hrs non-academic</span>}
      </p>
    );
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#000000] text-white">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p>Loading sessions...</p>
        </div>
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
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 sm:py-4">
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

                <div className="flex items-center justify-center flex-shrink-0">
                  <Image src="/klo2.svg" alt="Logo" width={40} height={40} className="drop-shadow-2xl sm:w-[50px] sm:h-[50px]" />
                </div>

                <div className="min-w-0 flex-1">
                  <h1 className="text-base sm:text-xl md:text-2xl font-bold bg-gradient-to-r from-white to-slate-200 bg-clip-text text-transparent truncate">
                    Manage Sessions
                  </h1>
                  <p className="text-[10px] sm:text-xs text-purple-400 font-medium truncate">
                    Year {currentYear || 'N/A'} • {sessions.length} Sessions
                  </p>
                </div>
              </div>

              <div className="text-right hidden md:block flex-shrink-0">
                <p className="text-xs sm:text-sm font-medium text-white max-w-[150px] lg:max-w-[200px] truncate">
                  {user?.email}
                </p>
              </div>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-10 animate-[fadeInUp_0.7s_ease-out]">
          {/* Sessions without times */}
          {missingTimesCount > 0 && (
            <div className="mb-4 px-4 py-3 rounded-2xl bg-amber-500/10 border border-amber-400/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <p className="text-sm text-amber-100">
                <strong>{missingTimesCount}</strong> session{missingTimesCount === 1 ? '' : 's'} ha
                {missingTimesCount === 1 ? 's' : 've'} no start/end time and count as <strong>0 hours</strong> for
                every student. Click <strong>Edit</strong> on each to set the times.
              </p>
              <button
                onClick={() => {
                  setOnlyMissingTimes((v) => !v);
                  setExpandedDate(null);
                }}
                className="px-3 py-2 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 text-xs sm:text-sm font-medium rounded-xl transition-all whitespace-nowrap"
              >
                {onlyMissingTimes ? 'Show all sessions' : 'Show only these'}
              </button>
            </div>
          )}

          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-end gap-2 mb-4">
            <button
              onClick={handleRefresh}
              disabled={refreshing || syncing}
              className="px-3 py-2 bg-white/5 hover:bg-white/10 border border-white/15 text-white/90 text-xs sm:text-sm font-medium rounded-xl transition-all disabled:opacity-50 flex items-center gap-1.5"
            >
              <svg className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              {refreshing ? 'Refreshing...' : 'Refresh'}
            </button>
            <button
              onClick={handleSyncSummary}
              disabled={syncing || refreshing}
              title="Rebuild the summary students use"
              className="px-3 py-2 bg-purple-500/15 hover:bg-purple-500/25 border border-purple-400/30 text-purple-200 text-xs sm:text-sm font-medium rounded-xl transition-all disabled:opacity-50"
            >
              {syncing ? 'Syncing...' : 'Sync Summary'}
            </button>
          </div>

          {sessions.length === 0 ? (
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-10 text-center">
              <svg className="w-16 h-16 text-white/30 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <p className="text-white/60 mb-4">No sessions created yet.</p>
              <button
                onClick={() => router.push('/attendance/admin/sessions/create')}
                className="px-6 py-3 bg-gradient-to-r from-purple-500 to-pink-600 hover:from-purple-600 hover:to-pink-700 text-white font-semibold rounded-xl shadow-lg transition-all"
              >
                Create First Session
              </button>
            </div>
          ) : Object.keys(sessionsByDate).length === 0 ? (
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-10 text-center">
              <p className="text-white/60">All sessions have start and end times. 🎉</p>
            </div>
          ) : (
            <div className="space-y-4">
              {Object.entries(sessionsByDate)
                .sort(([dateA], [dateB]) => dateB.localeCompare(dateA))
                .map(([date, dateSessionsRaw]) => {
                  const dateSessions = [...dateSessionsRaw].sort(
                    (a, b) => (a.sessionNumber || 0) - (b.sessionNumber || 0)
                  );
                  const isExpanded = expandedDate === date;
                  const nonAcadDay = isNonAcadDay(date);
                  const activeSessions = dateSessions.filter((s) => s.status !== 'cancelled');
                  const dayHours = activeSessions.reduce(
                    (acc, s) => {
                      const h = getSessionHoursBreakdown(s, nonAcadDay);
                      return { total: acc.total + h.total, nonAcademic: acc.nonAcademic + h.nonAcademic };
                    },
                    { total: 0, nonAcademic: 0 }
                  );
                  const cancelledCount = dateSessions.length - activeSessions.length;
                  const missingCount = activeSessions.filter((s) => !hasTimes(s)).length;

                  return (
                    <div
                      key={`date-group-${date}`}
                      className={`bg-white/5 backdrop-blur-xl border rounded-2xl overflow-hidden ${
                        nonAcadDay ? 'border-amber-400/40' : 'border-white/10'
                      }`}
                    >
                      {/* Date Header */}
                      <div className="flex flex-col sm:flex-row sm:items-center hover:bg-white/5 transition-all">
                      <button
                        onClick={() => setExpandedDate(isExpanded ? null : date)}
                        aria-expanded={isExpanded}
                        className="flex-1 min-w-0 flex items-center justify-between px-4 sm:px-6 py-4"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-purple-500/20 border border-purple-400/30 flex items-center justify-center flex-shrink-0">
                            <svg className="w-5 h-5 sm:w-6 sm:h-6 text-purple-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                            </svg>
                          </div>
                          <div className="text-left min-w-0">
                            <p className="text-base sm:text-lg font-bold text-white truncate">
                              {new Date(date + 'T00:00:00').toLocaleDateString('en-US', {
                                weekday: 'long',
                                month: 'long',
                                day: 'numeric',
                                year: 'numeric',
                              })}
                            </p>
                            <p className="text-xs text-white/60">
                              {dateSessions.length} session{dateSessions.length !== 1 ? 's' : ''} •{' '}
                              <span className="text-purple-300">{formatHours(dayHours.total)} hrs</span>
                              {dayHours.nonAcademic > 0 && (
                                <span className="text-amber-300"> ({formatHours(dayHours.nonAcademic)} non-academic)</span>
                              )}
                              {nonAcadDay && <span className="text-amber-300 font-medium"> • Non-academic day</span>}
                              {missingCount > 0 && <span className="text-amber-300"> • {missingCount} need time</span>}
                              {cancelledCount > 0 && <span className="text-red-300/80"> • {cancelledCount} cancelled</span>}
                            </p>
                          </div>
                        </div>
                        <svg
                          className={`w-5 h-5 text-white/60 transition-transform flex-shrink-0 ${isExpanded ? 'rotate-180' : ''}`}
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                        </svg>
                      </button>

                      {/* Academic / Non-academic day toggle */}
                      <div className="flex items-center justify-between sm:justify-end gap-3 px-4 sm:px-0 sm:pr-6 pb-4 sm:pb-0 sm:pl-2 border-t sm:border-t-0 border-white/5 pt-3 sm:pt-0">
                        <span className={`text-xs font-medium whitespace-nowrap ${nonAcadDay ? 'text-amber-300' : 'text-white/60'}`}>
                          {nonAcadDay ? 'Non-academic day' : 'Academic day'}
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={nonAcadDay}
                          aria-label={`Mark ${date} as a non-academic day`}
                          title={
                            nonAcadDay
                              ? 'All sessions on this day count as non-academic. Click to make it a normal academic day.'
                              : 'Click to count every session on this day as non-academic.'
                          }
                          onClick={() => handleToggleNonAcademicDay(date)}
                          disabled={togglingDate === date}
                          className={`relative inline-flex h-7 w-12 flex-shrink-0 rounded-full border transition-colors disabled:opacity-50 ${
                            nonAcadDay ? 'bg-amber-500 border-amber-400' : 'bg-white/10 border-white/20'
                          }`}
                        >
                          <span
                            className={`absolute top-0.5 h-[22px] w-[22px] rounded-full bg-white shadow transition-all ${
                              nonAcadDay ? 'left-[22px]' : 'left-0.5'
                            }`}
                          />
                        </button>
                      </div>
                      </div>

                      {/* Sessions List */}
                      {isExpanded && (
                        <div className="border-t border-white/10 bg-black/20">
                          <div className="p-3 sm:p-4 space-y-3">
                            {dateSessions.map((session) => {
                              const isProcessing = processingSession === session.sessionId;
                              const h = getSessionHoursBreakdown(session, nonAcadDay);

                              return (
                                <div key={session.sessionId} className="bg-white/5 border border-white/10 rounded-xl p-4">
                                  {editingSession === session.sessionId ? (
                                    // Edit Mode
                                    <div className="space-y-3">
                                      <div className="flex items-center gap-2 text-xs text-white/60 mb-2">
                                        <span className="font-medium">Session {session.sessionNumber}</span>
                                        <span>•</span>
                                        <span className="capitalize">{session.status || 'active'}</span>
                                      </div>
                                      <input
                                        type="text"
                                        value={editedName}
                                        onChange={(e) => setEditedName(e.target.value)}
                                        aria-label="Session name"
                                        className="w-full bg-white/5 border border-white/20 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                                        placeholder="Session name"
                                        disabled={isProcessing}
                                      />
                                      <div className="grid grid-cols-2 gap-2">
                                        <div>
                                          <label className="block text-[11px] text-white/60 mb-1">Start time</label>
                                          <input
                                            type="time"
                                            value={editedStart}
                                            onChange={(e) => setEditedStart(e.target.value)}
                                            aria-label="Start time"
                                            disabled={isProcessing}
                                            className={timeInputClass(!!editedStart && !!editedEnd && !isValidTimeRange(editedStart, editedEnd))}
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[11px] text-white/60 mb-1">End time</label>
                                          <input
                                            type="time"
                                            value={editedEnd}
                                            onChange={(e) => setEditedEnd(e.target.value)}
                                            aria-label="End time"
                                            disabled={isProcessing}
                                            className={timeInputClass(!!editedStart && !!editedEnd && !isValidTimeRange(editedStart, editedEnd))}
                                          />
                                        </div>
                                      </div>
                                      <HoursPreview start={editedStart} end={editedEnd} date={date} />
                                      <p className="text-[11px] text-white/50">
                                        Changing the time updates every student&apos;s hours for this session.
                                      </p>
                                      <div className="flex gap-2">
                                        <button
                                          onClick={() => handleEditSave(session)}
                                          disabled={isProcessing}
                                          className="flex-1 px-4 py-2 bg-gradient-to-r from-emerald-500 to-green-600 hover:from-emerald-600 hover:to-green-700 text-white text-sm font-medium rounded-lg transition-all disabled:opacity-50"
                                        >
                                          {isProcessing ? 'Saving...' : 'Save'}
                                        </button>
                                        <button
                                          onClick={handleEditCancel}
                                          disabled={isProcessing}
                                          className="flex-1 px-4 py-2 bg-white/10 hover:bg-white/20 text-white text-sm font-medium rounded-lg transition-all disabled:opacity-50"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    // View Mode
                                    <div>
                                      <div className="flex items-start justify-between gap-3 mb-3">
                                        <div className="flex-1 min-w-0">
                                          <div className="flex flex-wrap items-center gap-2 mb-1">
                                            <span className="text-xs font-medium text-white/60">
                                              Session {session.sessionNumber}
                                            </span>
                                            <span className={`px-2 py-0.5 text-xs font-medium rounded-md border ${getStatusColor(session.status)}`}>
                                              {session.status || 'active'}
                                            </span>
                                            {h.hasTimes ? (
                                              <>
                                                <span className="px-2 py-0.5 text-xs font-medium rounded-md border bg-purple-500/15 text-purple-200 border-purple-400/30">
                                                  {formatTimeRange(session.startTime, session.endTime)} • {formatHours(h.total)} hrs
                                                </span>
                                                {h.nonAcademic > 0 && (
                                                  <span className="px-2 py-0.5 text-xs font-medium rounded-md border bg-amber-500/15 text-amber-200 border-amber-400/30">
                                                    {formatHours(h.nonAcademic)} hrs non-academic
                                                  </span>
                                                )}
                                              </>
                                            ) : (
                                              <span className="px-2 py-0.5 text-xs font-medium rounded-md border bg-amber-500/15 text-amber-200 border-amber-400/40">
                                                No time set • 0 hrs
                                              </span>
                                            )}
                                          </div>
                                          <p className={`text-sm sm:text-base font-semibold mb-1 ${session.status === 'cancelled' ? 'text-white/50 line-through' : 'text-white'}`}>
                                            {session.name}
                                          </p>
                                          {session.status === 'cancelled' && (
                                            <p className="text-xs text-red-300/70">Not counted in anyone&apos;s hours</p>
                                          )}
                                        </div>
                                      </div>

                                      <div className="flex flex-wrap gap-2">
                                        <button
                                          onClick={() => handleEditStart(session)}
                                          disabled={isProcessing}
                                          className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all disabled:opacity-50 border ${
                                            h.hasTimes
                                              ? 'bg-blue-500/20 hover:bg-blue-500/30 border-blue-500/30 text-blue-200'
                                              : 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/40 text-amber-100'
                                          }`}
                                        >
                                          <svg className="w-3 h-3 inline mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                          </svg>
                                          {h.hasTimes ? 'Edit' : 'Set time'}
                                        </button>

                                        <button
                                          onClick={() => handleStatusToggle(session)}
                                          disabled={isProcessing}
                                          className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all disabled:opacity-50 ${
                                            session.status === 'cancelled'
                                              ? 'bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/30 text-emerald-200'
                                              : 'bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/30 text-orange-200'
                                          }`}
                                        >
                                          {session.status === 'cancelled' ? 'Reactivate' : 'Cancel'}
                                        </button>

                                        <button
                                          onClick={() => handleDelete(session)}
                                          disabled={isProcessing}
                                          className="px-3 py-1.5 bg-red-500/20 hover:bg-red-500/30 border border-red-500/30 text-red-200 text-xs font-medium rounded-lg transition-all disabled:opacity-50"
                                        >
                                          {isProcessing ? (
                                            'Working...'
                                          ) : (
                                            <>
                                              <svg className="w-3 h-3 inline mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                              </svg>
                                              Delete
                                            </>
                                          )}
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}

                            {/* Add New Session Form (hidden while filtering) */}
                            {!onlyMissingTimes &&
                              (addingToDate === date ? (
                                <div className="bg-purple-500/10 border border-purple-400/30 rounded-xl p-4">
                                  <div className="space-y-3">
                                    <div className="flex items-center gap-2 text-xs text-purple-300 mb-2">
                                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                                      </svg>
                                      <span className="font-medium">Add New Session</span>
                                    </div>
                                    <input
                                      type="text"
                                      value={newSessionName}
                                      onChange={(e) => setNewSessionName(e.target.value)}
                                      aria-label="New session name"
                                      className="w-full bg-white/5 border border-purple-400/30 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                                      placeholder="Session name"
                                      disabled={addingSession}
                                      autoFocus
                                    />
                                    <div className="grid grid-cols-2 gap-2">
                                      <div>
                                        <label className="block text-[11px] text-white/60 mb-1">Start time</label>
                                        <input
                                          type="time"
                                          value={newStart}
                                          onChange={(e) => setNewStart(e.target.value)}
                                          aria-label="New session start time"
                                          disabled={addingSession}
                                          className={timeInputClass(!!newStart && !!newEnd && !isValidTimeRange(newStart, newEnd), 'border-purple-400/30')}
                                        />
                                      </div>
                                      <div>
                                        <label className="block text-[11px] text-white/60 mb-1">End time</label>
                                        <input
                                          type="time"
                                          value={newEnd}
                                          onChange={(e) => setNewEnd(e.target.value)}
                                          aria-label="New session end time"
                                          disabled={addingSession}
                                          className={timeInputClass(!!newStart && !!newEnd && !isValidTimeRange(newStart, newEnd), 'border-purple-400/30')}
                                        />
                                      </div>
                                    </div>
                                    <HoursPreview start={newStart} end={newEnd} date={date} />
                                    <div className="flex gap-2">
                                      <button
                                        onClick={handleAddSessionSave}
                                        disabled={addingSession || !newSessionName.trim() || !isValidTimeRange(newStart, newEnd)}
                                        className="flex-1 px-4 py-2 bg-gradient-to-r from-purple-500 to-pink-600 hover:from-purple-600 hover:to-pink-700 text-white text-sm font-medium rounded-lg transition-all disabled:opacity-50"
                                      >
                                        {addingSession ? 'Adding...' : 'Add Session'}
                                      </button>
                                      <button
                                        onClick={handleAddSessionCancel}
                                        disabled={addingSession}
                                        className="flex-1 px-4 py-2 bg-white/10 hover:bg-white/20 text-white text-sm font-medium rounded-lg transition-all disabled:opacity-50"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <button
                                  onClick={() => handleAddSessionStart(date)}
                                  className="w-full px-4 py-3 bg-purple-500/10 hover:bg-purple-500/20 border border-purple-400/30 hover:border-purple-400/50 text-purple-300 rounded-xl transition-all flex items-center justify-center gap-2 text-sm font-medium"
                                >
                                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                                  </svg>
                                  Add New Session
                                </button>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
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
