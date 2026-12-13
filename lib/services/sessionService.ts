// lib/services/sessionService.ts
import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  query,
  where,
  serverTimestamp,
  updateDoc,
  writeBatch,
  getCountFromServer,
  arrayUnion,
  arrayRemove,
  deleteField,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { getYearCollectionName } from './settingsService';
import { TTLCache } from '../utils/ttlCache';

// =====================================================================
// Time & hours
// =====================================================================

/** From this time (IST, 24-hour HH:MM) onwards, hours are NON-ACADEMIC. */
export const NON_ACADEMIC_START = '16:30';

/** The non-academic percentage is out of this many hours. */
export const NON_ACADEMIC_TARGET_HOURS = 40;

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "HH:MM" (24-hour) -> minutes since midnight, or null if invalid. */
export const timeToMinutes = (t?: string | null): number | null => {
  if (!t || !TIME_RE.test(t)) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};

/** Longest session allowed. Stops mistakes like 10:00 -> 09:00 becoming 23 hours. */
export const MAX_SESSION_HOURS = 12;

/** Message to show when a time range is not accepted. */
export const TIME_RANGE_ERROR = `Session must be between 1 minute and ${MAX_SESSION_HOURS} hours (end can be after midnight)`;

/**
 * Start/end in minutes. If the end is EARLIER than the start, the session
 * runs past midnight (e.g. 23:00 -> 03:00), so the end moves to the next day.
 * The session still belongs to the date it was created for.
 * Returns null when invalid (missing times, start == end, or longer than MAX_SESSION_HOURS).
 */
const sessionMinutes = (
  start?: string | null,
  end?: string | null
): { start: number; end: number } | null => {
  const s = timeToMinutes(start);
  const e = timeToMinutes(end);
  if (s === null || e === null || e === s) return null;
  const endAdj = e > s ? e : e + 24 * 60; // past midnight -> next day
  if (endAdj - s > MAX_SESSION_HOURS * 60) return null;
  return { start: s, end: endAdj };
};

/** Valid range. The end may be after midnight (next day). */
export const isValidTimeRange = (start?: string | null, end?: string | null): boolean =>
  sessionMinutes(start, end) !== null;

/** True when the session ends after midnight, e.g. 23:00 -> 03:00. */
export const endsNextDay = (start?: string | null, end?: string | null): boolean => {
  const s = timeToMinutes(start);
  const e = timeToMinutes(end);
  return s !== null && e !== null && e < s && isValidTimeRange(start, end);
};

/** "11:00 PM – 3:00 AM (next day)" */
export const formatTimeRange = (start?: string | null, end?: string | null): string =>
  `${formatTime12(start)} – ${formatTime12(end)}${endsNextDay(start, end) ? ' (next day)' : ''}`;

/** "17:30" -> "5:30 PM" */
export const formatTime12 = (t?: string | null): string => {
  const mins = timeToMinutes(t);
  if (mins === null) return '';
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
};

/** 2 -> "2", 1.5 -> "1.5", 0.333.. -> "0.33" */
export const formatHours = (h: number): string =>
  Number.isInteger(h) ? `${h}` : `${parseFloat(h.toFixed(2))}`;

export interface SessionHoursBreakdown {
  hasTimes: boolean;   // false -> session counts 0 hours until times are set
  total: number;       // end - start
  academic: number;    // part before NON_ACADEMIC_START
  nonAcademic: number; // part at/after NON_ACADEMIC_START
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Hours of a session from its start/end time.
 * A session crossing NON_ACADEMIC_START is split,
 * e.g. with 16:30: 16:00-18:00 = 0.5 academic + 1.5 non-academic.
 * A session past midnight (e.g. 23:00-03:00) counts on the date it was created for;
 * the hours after midnight are part of that evening, so they are non-academic.
 * On a NON-ACADEMIC DAY every hour is non-academic, whatever the time.
 * No (valid) times -> 0 hours.
 */
export const getSessionHoursBreakdown = (
  s?: { startTime?: string | null; endTime?: string | null } | null,
  nonAcademicDay: boolean = false
): SessionHoursBreakdown => {
  const range = sessionMinutes(s?.startTime, s?.endTime);
  if (!range) {
    return { hasTimes: false, total: 0, academic: 0, nonAcademic: 0 };
  }
  const { start, end } = range;

  if (nonAcademicDay) {
    const total = round2((end - start) / 60);
    return { hasTimes: true, total, academic: 0, nonAcademic: total };
  }

  const cutoff = timeToMinutes(NON_ACADEMIC_START)!;
  const academicMin = Math.max(0, Math.min(end, cutoff) - start);
  const nonAcademicMin = Math.max(0, end - Math.max(start, cutoff));

  return {
    hasTimes: true,
    total: round2((end - start) / 60),
    academic: round2(academicMin / 60),
    nonAcademic: round2(nonAcademicMin / 60),
  };
};

/** A new session: plain name (no times -> 0 hrs) or { name, startTime, endTime }. */
export type NewSession = string | { name: string; startTime?: string; endTime?: string };

// =====================================================================
// Types
// =====================================================================

export interface Session {
  sessionId: string;
  date: string; // YYYY-MM-DD
  sessionNumber: number;
  name: string;
  startTime?: string; // "HH:MM" 24-hour, IST. Missing on old sessions -> 0 hrs
  endTime?: string;   // "HH:MM" 24-hour, IST
  createdBy: string;
  createdAt: any;
  status: 'active' | 'completed' | 'cancelled';
  attendanceCount: number;
  year: string;
}

/**
 * Sessions summary: { "2026-11-04": [1,2,3] }
 * Only NON-cancelled sessions are listed.
 */
export type SessionsSummary = Record<string, number[]>;

/** Times per session: { "2026-11-04": { "1": { start: "09:00", end: "11:00" } } } */
export type SessionTimesMap = Record<string, Record<string, { start: string; end: string }>>;

/** Days the admin marked as fully non-academic: { "2026-12-20": true } */
export type NonAcademicDaysMap = Record<string, boolean>;

/**
 * Everything in ONE doc: years/{year}/meta/sessionsSummary
 *   { dates, times, nonAcademicDays }
 * so student pages learn which sessions exist AND their hours with 1 read.
 */
export interface SessionsSummaryDoc {
  dates: SessionsSummary;
  times: SessionTimesMap;
  nonAcademicDays: NonAcademicDaysMap;
}

// =====================================================================
// Caches
// =====================================================================

// Session lists change rarely: cache per year for 5 minutes.
const sessionsCache = new TTLCache<Session[]>(5 * 60 * 1000);
// Summary doc cache (2 min).
const summaryCache = new TTLCache<SessionsSummaryDoc>(2 * 60 * 1000);

// Firestore allows 500 operations per batch; stay safely below.
const BATCH_LIMIT = 450;

const summaryRef = (year: string) =>
  doc(db, getYearCollectionName('meta', year), 'sessionsSummary');

const invalidate = (year: string) => {
  sessionsCache.delete(year);
  summaryCache.delete(year);
};

/**
 * Today's date as YYYY-MM-DD in the user's LOCAL timezone.
 * `new Date().toISOString()` is UTC, so in India "today" would still be
 * yesterday between 12:00 AM and 5:30 AM.
 */
export const getLocalDateString = (d: Date = new Date()): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// =====================================================================
// Summary
// =====================================================================

/** Full summary doc: dates + times + non-academic days (1 read, cached 2 min). */
export const getSessionsSummaryWithTimes = async (
  year: string,
  force = false
): Promise<SessionsSummaryDoc> => {
  if (!force) {
    const cached = summaryCache.get(year);
    if (cached) return cached;
  }

  try {
    const snap = await getDoc(summaryRef(year));
    const data = snap.exists() ? snap.data() : {};
    const summary: SessionsSummaryDoc = {
      dates: (data.dates || {}) as SessionsSummary,
      times: (data.times || {}) as SessionTimesMap,
      nonAcademicDays: (data.nonAcademicDays || {}) as NonAcademicDaysMap,
    };
    summaryCache.set(year, summary);
    return summary;
  } catch (error) {
    console.error('Error getting sessions summary:', error);
    return { dates: {}, times: {}, nonAcademicDays: {} };
  }
};

/** Dates only (kept for existing callers). Same read + cache as above. */
export const getSessionsSummary = async (
  year: string,
  force = false
): Promise<SessionsSummary> => (await getSessionsSummaryWithTimes(year, force)).dates;

/** Total non-cancelled sessions from a summary (0 reads). */
export const getTotalSessionsFromSummary = (summary: SessionsSummary): number =>
  Object.values(summary).reduce((n, list) => n + (list?.length || 0), 0);

/** Dates that have at least one session, newest first (0 reads). */
export const getSummaryDates = (summary: SessionsSummary): string[] =>
  Object.keys(summary)
    .filter((d) => (summary[d] || []).length > 0)
    .sort((a, b) => b.localeCompare(a));

/** Is this date marked as a fully non-academic day? (0 reads) */
export const isNonAcademicDay = (summary: SessionsSummaryDoc, date: string): boolean =>
  summary.nonAcademicDays?.[date] === true;

/** Hours of one session from the summary (0 reads). No times -> 0 hrs. */
export const getHoursFromSummary = (
  summary: SessionsSummaryDoc,
  date: string,
  sessionNumber: number
): SessionHoursBreakdown => {
  const t = summary.times?.[date]?.[String(sessionNumber)];
  return getSessionHoursBreakdown({ startTime: t?.start, endTime: t?.end }, isNonAcademicDay(summary, date));
};

/**
 * Mark a whole date as non-academic (true) or back to a normal academic day (false).
 * 1 write. Every student's hours for that date update automatically.
 */
export const setNonAcademicDay = async (
  year: string,
  date: string,
  nonAcademic: boolean
): Promise<void> => {
  await setDoc(
    summaryRef(year),
    { nonAcademicDays: { [date]: nonAcademic ? true : deleteField() } },
    { merge: true }
  );
  summaryCache.delete(year);
};

/**
 * Rebuild the summary from all session docs.
 * Cost: 1 read per session + 1 write. Use the "Sync Summary" admin button.
 */
export const rebuildSessionsSummary = async (year: string): Promise<SessionsSummaryDoc> => {
  // Non-academic day flags exist ONLY in the summary doc, so keep them
  const existing = await getSessionsSummaryWithTimes(year, true);
  const nonAcademicDays = { ...existing.nonAcademicDays };
  const sessions = await getAllSessions(year, true);

  const dates: SessionsSummary = {};
  const times: SessionTimesMap = {};

  sessions.forEach((s) => {
    // Times are kept for cancelled sessions too, so reactivating keeps them
    if (isValidTimeRange(s.startTime, s.endTime)) {
      (times[s.date] ||= {})[String(s.sessionNumber)] = { start: s.startTime!, end: s.endTime! };
    }
    if (s.status !== 'cancelled') {
      (dates[s.date] ||= []).push(s.sessionNumber);
    }
  });
  Object.values(dates).forEach((list) => list.sort((a, b) => a - b));

  // Full replace (no merge) so stale dates and the old `hours` map disappear.
  await setDoc(summaryRef(year), { dates, times, nonAcademicDays });
  summaryCache.delete(year);
  console.log(`✅ Rebuilt sessions summary for ${year} (${sessions.length} sessions)`);
  return { dates, times, nonAcademicDays };
};

/**
 * Find a session's date + number without a read when possible:
 * the caller's hint, then the cached list, then 1 getDoc.
 */
const resolveSession = async (
  year: string,
  sessionId: string,
  hint?: Pick<Session, 'date' | 'sessionNumber'>
): Promise<Pick<Session, 'date' | 'sessionNumber'> | null> => {
  if (hint?.date && hint.sessionNumber) return hint;

  const cached = sessionsCache.get(year)?.find((s) => s.sessionId === sessionId);
  if (cached) return { date: cached.date, sessionNumber: cached.sessionNumber };

  const snap = await getDoc(doc(db, getYearCollectionName('sessions', year), sessionId));
  if (!snap.exists()) return null;
  const data = snap.data() as Session;
  return { date: data.date, sessionNumber: data.sessionNumber };
};

// =====================================================================
// Sessions
// =====================================================================

/**
 * Create multiple sessions for a date (sessions + summary in ONE batch).
 * `sessions` can be plain names or { name, startTime, endTime }.
 * `options.nonAcademicDay` marks the whole date as non-academic in the same batch.
 */
export const createSessions = async (
  year: string,
  date: string,
  sessions: NewSession[],
  createdBy: string,
  options: { nonAcademicDay?: boolean } = {}
): Promise<void> => {
  const colName = getYearCollectionName('sessions', year);
  const batch = writeBatch(db);
  const timesForDate: Record<string, { start: string; end: string }> = {};

  sessions.forEach((entry, index) => {
    const sessionNumber = index + 1;
    const name = typeof entry === 'string' ? entry : entry.name;
    const startTime = typeof entry === 'string' ? undefined : entry.startTime;
    const endTime = typeof entry === 'string' ? undefined : entry.endTime;
    const hasTimes = isValidTimeRange(startTime, endTime);
    const sessionId = `session_${date.replace(/-/g, '')}_${sessionNumber}`;

    const sessionData: Session = {
      sessionId,
      date,
      sessionNumber,
      name: (name || '').trim() || `Session ${sessionNumber}`,
      ...(hasTimes ? { startTime, endTime } : {}),
      createdBy,
      createdAt: serverTimestamp(),
      status: 'active',
      attendanceCount: 0,
      year,
    };

    batch.set(doc(db, colName, sessionId), sessionData);
    if (hasTimes) timesForDate[String(sessionNumber)] = { start: startTime!, end: endTime! };
  });

  // Summary: replace this date's list + times (merge keeps the other dates)
  batch.set(
    summaryRef(year),
    {
      dates: { [date]: sessions.map((_, i) => i + 1) },
      times: { [date]: timesForDate },
      nonAcademicDays: { [date]: options.nonAcademicDay ? true : deleteField() },
    },
    { merge: true }
  );

  await batch.commit();
  invalidate(year);
  console.log(`✅ Created ${sessions.length} sessions for ${date}`);
};

// Get sessions by date
export const getSessionsByDate = async (year: string, date: string): Promise<Session[]> => {
  try {
    const colName = getYearCollectionName('sessions', year);
    const snap = await getDocs(query(collection(db, colName), where('date', '==', date)));

    const sessions: Session[] = [];
    snap.forEach((d) => {
      const data = d.data() as Session;
      if (data && data.sessionId && data.date) sessions.push(data);
    });

    sessions.sort((a, b) => (a.sessionNumber || 0) - (b.sessionNumber || 0));
    return sessions;
  } catch (error) {
    console.error('Error getting sessions by date:', error);
    return [];
  }
};

// Get all sessions for a year (1 read per session, then cached 5 min)
export const getAllSessions = async (year: string, force = false): Promise<Session[]> => {
  if (!force) {
    const cached = sessionsCache.get(year);
    if (cached) return [...cached];
  }

  try {
    const colName = getYearCollectionName('sessions', year);
    const snap = await getDocs(collection(db, colName));

    const sessions: Session[] = [];
    snap.forEach((d) => {
      if (d.id === 'metadata' || d.id === '_init') return;

      const data = d.data() as Session;
      if (data && data.sessionId && data.date && typeof data.date === 'string') {
        sessions.push(data);
      } else {
        console.warn(`Invalid session data found for document ${d.id}:`, data);
      }
    });

    sessions.sort((a, b) => {
      const dateA = a.date || '';
      const dateB = b.date || '';
      if (dateA === dateB) return (a.sessionNumber || 0) - (b.sessionNumber || 0);
      if (!dateA) return 1;
      if (!dateB) return -1;
      return dateB.localeCompare(dateA); // newest date first
    });

    sessionsCache.set(year, sessions);
    return [...sessions];
  } catch (error) {
    console.error('Error getting all sessions:', error);
    return [];
  }
};

// Get single session by ID
export const getSessionById = async (year: string, sessionId: string): Promise<Session | null> => {
  try {
    const colName = getYearCollectionName('sessions', year);
    const snap = await getDoc(doc(db, colName, sessionId));
    if (!snap.exists()) return null;

    const data = snap.data() as Session;
    if (!data.sessionId || !data.date) {
      console.error('Invalid session data:', data);
      return null;
    }
    return data;
  } catch (error) {
    console.error('Error getting session by ID:', error);
    return null;
  }
};

// Update session name (summary has no names, so no summary change)
export const updateSessionName = async (
  year: string,
  sessionId: string,
  newName: string
): Promise<void> => {
  try {
    if (!newName || !newName.trim()) {
      throw new Error('Session name cannot be empty');
    }
    const colName = getYearCollectionName('sessions', year);
    await updateDoc(doc(db, colName, sessionId), { name: newName.trim() });
    invalidate(year);
  } catch (error) {
    console.error('Error updating session name:', error);
    throw error;
  }
};

/**
 * Set / change a session's start and end time: session doc + summary in one batch.
 * Every student's hours for this session update automatically, because hours
 * are worked out from the session's times, not stored on attendance records.
 * Also removes the old `hours` field from sessions created with that feature.
 */
export const updateSessionTimes = async (
  year: string,
  sessionId: string,
  startTime: string,
  endTime: string,
  sessionHint?: Pick<Session, 'date' | 'sessionNumber'>
): Promise<void> => {
  try {
    if (!isValidTimeRange(startTime, endTime)) {
      throw new Error(TIME_RANGE_ERROR);
    }

    const colName = getYearCollectionName('sessions', year);
    const info = await resolveSession(year, sessionId, sessionHint);

    const batch = writeBatch(db);
    batch.update(doc(db, colName, sessionId), { startTime, endTime, hours: deleteField() });
    if (info) {
      batch.set(
        summaryRef(year),
        { times: { [info.date]: { [String(info.sessionNumber)]: { start: startTime, end: endTime } } } },
        { merge: true }
      );
    }
    await batch.commit();

    invalidate(year);
  } catch (error) {
    console.error('Error updating session times:', error);
    throw error;
  }
};

/** Check if a session has attendance records (COUNT: ~1 read). */
export const checkSessionAttendance = async (
  year: string,
  sessionId: string
): Promise<{ hasAttendance: boolean; count: number }> => {
  try {
    const colName = getYearCollectionName('attendance', year);
    const snap = await getCountFromServer(
      query(collection(db, colName), where('sessionId', '==', sessionId))
    );
    const count = snap.data().count;
    return { hasAttendance: count > 0, count };
  } catch (error) {
    console.error('Error checking session attendance:', error);
    return { hasAttendance: false, count: 0 };
  }
};

/**
 * Delete session (and optionally its attendance).
 * Attendance is deleted in chunks; the session doc + summary entries are removed
 * last (one batch) so a failed run can be retried.
 */
export const deleteSession = async (
  year: string,
  sessionId: string,
  deleteAttendance: boolean = false,
  sessionHint?: Pick<Session, 'date' | 'sessionNumber'>
): Promise<void> => {
  try {
    const sessionColName = getYearCollectionName('sessions', year);
    const attendanceColName = getYearCollectionName('attendance', year);

    const info = await resolveSession(year, sessionId, sessionHint);

    let removedAttendance = 0;
    if (deleteAttendance) {
      const snap = await getDocs(
        query(collection(db, attendanceColName), where('sessionId', '==', sessionId))
      );
      for (let i = 0; i < snap.docs.length; i += BATCH_LIMIT) {
        const batch = writeBatch(db);
        snap.docs.slice(i, i + BATCH_LIMIT).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      removedAttendance = snap.size;
    }

    const finalBatch = writeBatch(db);
    finalBatch.delete(doc(db, sessionColName, sessionId));
    if (info) {
      finalBatch.set(
        summaryRef(year),
        {
          dates: { [info.date]: arrayRemove(info.sessionNumber) },
          times: { [info.date]: { [String(info.sessionNumber)]: deleteField() } },
        },
        { merge: true }
      );
    }
    await finalBatch.commit();

    invalidate(year);
    console.log(
      deleteAttendance
        ? `✅ Session ${sessionId} and ${removedAttendance} attendance records deleted`
        : `✅ Session deleted: ${sessionId}`
    );
  } catch (error) {
    console.error('Error deleting session:', error);
    throw error;
  }
};

/**
 * Auto-complete sessions whose date has passed.
 * Reads ALL active sessions, so it is throttled to once per local day per browser.
 */
export const updateSessionStatus = async (year: string, force: boolean = false): Promise<void> => {
  const today = getLocalDateString();
  const throttleKey = `sessionStatusSync:${year}`;

  if (!force && typeof window !== 'undefined') {
    try {
      if (window.localStorage.getItem(throttleKey) === today) return;
    } catch {
      /* storage unavailable: just run */
    }
  }

  try {
    const colName = getYearCollectionName('sessions', year);
    const snap = await getDocs(query(collection(db, colName), where('status', '==', 'active')));

    const sessionsToUpdate = snap.docs.filter((d) => {
      const data = d.data();
      return data && data.date && typeof data.date === 'string' && data.date < today;
    });

    for (let i = 0; i < sessionsToUpdate.length; i += BATCH_LIMIT) {
      const batch = writeBatch(db);
      sessionsToUpdate.slice(i, i + BATCH_LIMIT).forEach((d) => {
        batch.update(d.ref, { status: 'completed' });
      });
      await batch.commit();
    }

    if (sessionsToUpdate.length > 0) {
      invalidate(year);
      console.log(`✅ Updated ${sessionsToUpdate.length} sessions to completed`);
    }

    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(throttleKey, today);
      } catch {
        /* ignore */
      }
    }
  } catch (error) {
    console.error('Error updating session status:', error);
  }
};

/** Sessions count by status (uses the cached session list). */
export const getSessionsCountByStatus = async (
  year: string
): Promise<{ active: number; completed: number; cancelled: number; total: number }> => {
  try {
    const sessions = await getAllSessions(year);
    const counts = { active: 0, completed: 0, cancelled: 0, total: sessions.length };
    sessions.forEach((s) => {
      if (s.status === 'active') counts.active++;
      else if (s.status === 'completed') counts.completed++;
      else if (s.status === 'cancelled') counts.cancelled++;
    });
    return counts;
  } catch (error) {
    console.error('Error getting sessions count:', error);
    return { active: 0, completed: 0, cancelled: 0, total: 0 };
  }
};

// Get sessions for today (local timezone)
export const getTodaySessions = async (year: string): Promise<Session[]> => {
  try {
    return await getSessionsByDate(year, getLocalDateString());
  } catch (error) {
    console.error('Error getting today sessions:', error);
    return [];
  }
};

/** Cancel a session: status + summary entry in one batch (times are kept). */
export const cancelSession = async (
  year: string,
  sessionId: string,
  sessionHint?: Pick<Session, 'date' | 'sessionNumber'>
): Promise<void> => {
  try {
    const colName = getYearCollectionName('sessions', year);
    const info = await resolveSession(year, sessionId, sessionHint);

    const batch = writeBatch(db);
    batch.update(doc(db, colName, sessionId), { status: 'cancelled' });
    if (info) {
      batch.set(
        summaryRef(year),
        { dates: { [info.date]: arrayRemove(info.sessionNumber) } },
        { merge: true }
      );
    }
    await batch.commit();
    invalidate(year);
  } catch (error) {
    console.error('Error cancelling session:', error);
    throw error;
  }
};

/** Reactivate a session: status + summary entry in one batch. */
export const reactivateSession = async (
  year: string,
  sessionId: string,
  sessionHint?: Pick<Session, 'date' | 'sessionNumber'>
): Promise<void> => {
  try {
    const colName = getYearCollectionName('sessions', year);
    const info = await resolveSession(year, sessionId, sessionHint);

    const batch = writeBatch(db);
    batch.update(doc(db, colName, sessionId), { status: 'active' });
    if (info) {
      batch.set(
        summaryRef(year),
        { dates: { [info.date]: arrayUnion(info.sessionNumber) } },
        { merge: true }
      );
    }
    await batch.commit();
    invalidate(year);
  } catch (error) {
    console.error('Error reactivating session:', error);
    throw error;
  }
};

// Update attendance count for a session.
// NOTE: avoid calling this on every mark (hot document). Prefer checkSessionAttendance().
export const updateSessionAttendanceCount = async (
  year: string,
  sessionId: string,
  count: number
): Promise<void> => {
  try {
    const colName = getYearCollectionName('sessions', year);
    await updateDoc(doc(db, colName, sessionId), { attendanceCount: count });
    invalidate(year);
  } catch (error) {
    console.error('Error updating attendance count:', error);
    throw error;
  }
};

/**
 * Create a single session for a date (adding to an existing date).
 * Session doc + summary entries in one batch. Returns the created session.
 */
export const createSingleSession = async (
  year: string,
  date: string,
  sessionNumber: number,
  sessionName: string,
  createdBy: string,
  startTime?: string,
  endTime?: string
): Promise<Session> => {
  const colName = getYearCollectionName('sessions', year);
  const hasTimes = isValidTimeRange(startTime, endTime);

  // Unique ID using timestamp to avoid conflicts
  const sessionId = `session_${date.replace(/-/g, '')}_${sessionNumber}_${Date.now()}`;
  const ref = doc(db, colName, sessionId);

  const sessionData: Session = {
    sessionId,
    date,
    sessionNumber,
    name: sessionName.trim() || `New Session ${sessionNumber}`,
    ...(hasTimes ? { startTime, endTime } : {}),
    createdBy,
    createdAt: serverTimestamp(),
    status: 'active',
    attendanceCount: 0,
    year,
  };

  const batch = writeBatch(db);
  batch.set(ref, sessionData);
  batch.set(
    summaryRef(year),
    {
      dates: { [date]: arrayUnion(sessionNumber) },
      ...(hasTimes
        ? { times: { [date]: { [String(sessionNumber)]: { start: startTime!, end: endTime! } } } }
        : {}),
    },
    { merge: true }
  );
  await batch.commit();

  invalidate(year);
  console.log(`✅ Created session ${sessionNumber} for ${date}`);
  return sessionData;
};

/**
 * Number of sessions in a year (COUNT: ~1 read). Counts cancelled sessions too.
 */
export const getSessionCount = async (year: string): Promise<number> => {
  try {
    const colName = getYearCollectionName('sessions', year);
    const snap = await getCountFromServer(
      query(collection(db, colName), where('date', '>=', '0'))
    );
    return snap.data().count;
  } catch (error) {
    console.error('Error counting sessions:', error);
    return 0;
  }
};
