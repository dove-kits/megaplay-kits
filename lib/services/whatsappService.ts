// lib/services/whatsappService.ts
//
// WhatsApp group invite:
//  - The admin saves a group link (stored in settings/app -> whatsappGroup).
//  - A student who is marked present (any category) AFTER the link was added
//    sees a "Join" popup every time they open the app, until they click Join.
//  - Clicking Join is saved in years/{year}/whatsappJoins/{REGNO}, so the popup
//    never shows again for that group.
//  - Saving a NEW group (new id) starts the cycle again for everyone.
import {
  collection,
  doc,
  getDoc,
  query,
  where,
  setDoc,
  deleteField,
  serverTimestamp,
  getCountFromServer,
  Timestamp,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { getAppSettings, getYearCollectionName, SETTINGS_DOC_PATH } from './settingsService';
import { getSessionsSummary, getSummaryDates, getLocalDateString } from './sessionService';
import { getStudentAttendanceByDates } from './attendanceService';

export interface WhatsAppGroup {
  id: string;               // changes only when a NEW group is posted
  link: string;             // https://chat.whatsapp.com/...
  name?: string;            // optional label shown in the popup
  addedAt: Timestamp | null; // server time the group was posted
  addedBy?: string;
}

const WA_LINK_RE = /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]{10,}\/?(\?.*)?$/;

/** Only real WhatsApp group invite links are accepted. */
export const isValidWhatsAppLink = (link: string): boolean => WA_LINK_RE.test(link.trim());

const settingsRef = () => doc(db, SETTINGS_DOC_PATH);
const joinsCol = (year: string) => getYearCollectionName('whatsappJoins', year);

// ---------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------

/** Current group, or null if none is set. (Reads the settings doc.) */
export const getWhatsAppGroup = async (): Promise<WhatsAppGroup | null> => {
  const settings = (await getAppSettings()) as Record<string, any> | null;
  const g = settings?.whatsappGroup;
  if (!g?.link || !g?.id) return null;
  return {
    id: g.id,
    link: g.link,
    name: g.name || '',
    addedAt: g.addedAt ?? null,
    addedBy: g.addedBy,
  };
};

/**
 * Post a NEW group. Everyone who is marked present from now on sees the popup,
 * including students who joined an earlier group.
 */
export const postNewWhatsAppGroup = async (
  link: string,
  name: string,
  addedBy: string
): Promise<void> => {
  if (!isValidWhatsAppLink(link)) throw new Error('Not a valid WhatsApp group link');
  await setDoc(
    settingsRef(),
    {
      whatsappGroup: {
        id: `wa_${Date.now()}`,
        link: link.trim(),
        name: name.trim(),
        addedAt: serverTimestamp(),
        addedBy,
      },
    },
    { merge: true }
  );
};

/**
 * Fix the link / name of the CURRENT group (e.g. a typo or a reset invite link).
 * Keeps the same id, so students who already joined do not see the popup again.
 */
export const updateWhatsAppGroupDetails = async (link: string, name: string): Promise<void> => {
  if (!isValidWhatsAppLink(link)) throw new Error('Not a valid WhatsApp group link');
  await setDoc(
    settingsRef(),
    { whatsappGroup: { link: link.trim(), name: name.trim() } },
    { merge: true }
  );
};

/** Remove the group: nobody sees the popup any more. */
export const removeWhatsAppGroup = async (): Promise<void> => {
  await setDoc(settingsRef(), { whatsappGroup: deleteField() }, { merge: true });
};

/** How many students clicked Join for this group (COUNT: ~1 read). */
export const countWhatsAppJoins = async (year: string, groupId: string): Promise<number> => {
  const snap = await getCountFromServer(
    query(collection(db, joinsCol(year)), where('groupId', '==', groupId))
  );
  return snap.data().count;
};

// ---------------------------------------------------------------------
// Student
// ---------------------------------------------------------------------

/** Did this student already click Join for this group? (1 read) */
export const hasJoinedWhatsAppGroup = async (
  year: string,
  regno: string,
  groupId: string
): Promise<boolean> => {
  const snap = await getDoc(doc(db, joinsCol(year), regno.toUpperCase()));
  return snap.exists() && snap.data()?.groupId === groupId;
};

/** Save that this student clicked Join (1 write). */
export const markWhatsAppGroupJoined = async (
  year: string,
  regno: string,
  uid: string,
  groupId: string
): Promise<void> => {
  await setDoc(doc(db, joinsCol(year), regno.toUpperCase()), {
    groupId,
    uid,
    regno: regno.toUpperCase(),
    joinedAt: serverTimestamp(),
  });
};

/**
 * Was this student marked present (any category) at or after `since`?
 *
 * NO NEW INDEX: it reuses what the attendance pages already use.
 *  1. Session dates from the summary doc (1 read, usually cached).
 *  2. Only dates from the day the link was posted up to today.
 *  3. This student's records on those dates via getStudentAttendanceByDates
 *     (existing regno + date index; ~1 read per record found).
 *  4. Keep only records marked at/after the exact time the link was posted.
 */
export const wasMarkedPresentSince = async (
  year: string,
  regno: string,
  since: Timestamp
): Promise<boolean> => {
  const sinceMs = since.toMillis();
  const sinceDate = getLocalDateString(since.toDate());
  const today = getLocalDateString();

  const summary = await getSessionsSummary(year);
  const dates = getSummaryDates(summary).filter((d) => d >= sinceDate && d <= today);
  if (dates.length === 0) return false;

  const records = await getStudentAttendanceByDates(year, regno, dates);
  return records.some((r) => {
    const at = r.markedAt;
    const ms =
      at && typeof at.toMillis === 'function'
        ? at.toMillis()
        : at && typeof at.toDate === 'function'
          ? at.toDate().getTime()
          : 0;
    return ms >= sinceMs;
  });
};
