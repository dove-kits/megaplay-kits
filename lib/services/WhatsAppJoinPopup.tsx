'use client';

import { useEffect, useState } from 'react';
import {
  getWhatsAppGroup,
  hasJoinedWhatsAppGroup,
  markWhatsAppGroupJoined,
  wasMarkedPresentSince,
  WhatsAppGroup,
} from '@/lib/services/whatsappService';

interface Props {
  year: string | null;
  regno?: string | null;
  uid?: string | null;
}

// localStorage helpers (storage can be blocked: never let that break the page)
const safeGet = (k: string): string | null => {
  try {
    return window.localStorage.getItem(k);
  } catch {
    return null;
  }
};
const safeSet = (k: string, v: string) => {
  try {
    window.localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
};

/**
 * Shows a "Join our WhatsApp group" popup when ALL of these are true:
 *  1. the admin has posted a group link,
 *  2. this student was marked present at least once AFTER the link was posted,
 *  3. this student has not clicked Join for this group yet.
 *
 * It appears every time the student opens the page until they click Join.
 * Cost per visit: settings (1) + join check (1) + presence check (summary 1 +
 * this student's records since the link was posted; remembered on this device
 * once true). After Join: 0 extra reads on this device. No Firestore index needed.
 */
export default function WhatsAppJoinPopup({ year, regno, uid }: Props) {
  const [group, setGroup] = useState<WhatsAppGroup | null>(null);
  const [open, setOpen] = useState(false);

  const keyFor = (kind: 'joined' | 'eligible', g: WhatsAppGroup) =>
    `wa:${kind}:${year}:${g.id}:${(regno || '').toUpperCase()}`;

  useEffect(() => {
    if (!year || !regno) return;
    let cancelled = false;

    (async () => {
      try {
        const g = await getWhatsAppGroup();
        if (!g || !g.addedAt) return;

        // Joined already (this device knows) -> nothing to do, no more reads
        if (safeGet(keyFor('joined', g))) return;

        // Joined already (maybe on another device)
        if (await hasJoinedWhatsAppGroup(year, regno, g.id)) {
          safeSet(keyFor('joined', g), '1');
          return;
        }

        // Marked present since the link was posted? (remembered once true)
        let eligible = safeGet(keyFor('eligible', g)) === '1';
        if (!eligible) {
          eligible = await wasMarkedPresentSince(year, regno, g.addedAt);
          if (eligible) safeSet(keyFor('eligible', g), '1');
        }

        if (!cancelled && eligible) {
          setGroup(g);
          setOpen(true);
        }
      } catch (error) {
        // Never block the page because of the popup
        console.error('WhatsApp popup check failed:', error);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, regno]);

  // Stop the page behind from scrolling while the popup is open
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open || !group || !year || !regno) return null;

  const handleJoin = () => {
    // The <a> opens WhatsApp; we only record the click and close the popup.
    safeSet(keyFor('joined', group), '1');
    setOpen(false);
    markWhatsAppGroupJoined(year, regno, uid || '', group.id).catch((error) =>
      console.error('Failed to save WhatsApp join:', error)
    );
  };

  return (
    <div
      className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wa-popup-title"
    >
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm"></div>

      <div className="relative w-full max-w-md bg-gradient-to-br from-slate-900/95 to-emerald-950/95 border border-emerald-400/30 rounded-3xl p-6 sm:p-8 shadow-2xl animate-[waPop_0.3s_ease-out]">
        <div className="flex justify-center mb-5">
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-emerald-500/20 border-2 border-emerald-400/50 flex items-center justify-center">
            <svg className="w-8 h-8 sm:w-10 sm:h-10 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M17 8h2a2 2 0 012 2v6a2 2 0 01-2 2h-2v4l-4-4H9a1.994 1.994 0 01-1.414-.586m0 0L11 14h4a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2v4l.586-.586z"
              />
            </svg>
          </div>
        </div>

        <h2 id="wa-popup-title" className="text-xl sm:text-2xl font-bold text-center text-white mb-2">
          Join the WhatsApp group
        </h2>
        {group.name && (
          <p className="text-center text-emerald-300 font-semibold mb-2">{group.name}</p>
        )}
        <p className="text-center text-white/70 text-sm mb-6">
          You&apos;ve been marked present. Join the group to get updates and announcements.
        </p>

        <a
          href={group.link}
          target="_blank"
          rel="noopener noreferrer"
          onClick={handleJoin}
          className="flex items-center justify-center gap-2 w-full bg-gradient-to-r from-emerald-500 to-green-600 hover:from-emerald-600 hover:to-green-700 text-white font-semibold py-3.5 px-6 rounded-2xl shadow-lg transition-all active:scale-[0.98]"
        >
          Join Group
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
          </svg>
        </a>

        {/* Closes for this visit only: the popup comes back next time until Join is clicked */}
        <button
          onClick={() => setOpen(false)}
          className="w-full mt-3 py-2.5 text-sm text-white/50 hover:text-white/80 transition-colors"
        >
          Remind me later
        </button>
      </div>

      <style jsx global>{`
        @keyframes waPop {
          from {
            opacity: 0;
            transform: translateY(20px) scale(0.97);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
      `}</style>
    </div>
  );
}
