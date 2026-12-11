'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { getAppSettings } from '@/lib/services/settingsService';
import { isAttendanceFaculty } from '@/lib/services/attendanceFacultyService';
import {
  getWhatsAppGroup,
  postNewWhatsAppGroup,
  updateWhatsAppGroupDetails,
  removeWhatsAppGroup,
  countWhatsAppJoins,
  isValidWhatsAppLink,
  WhatsAppGroup,
} from '@/lib/services/whatsappService';

export default function WhatsAppGroupAdminPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [currentYear, setCurrentYear] = useState<string | null>(null);
  const [group, setGroup] = useState<WhatsAppGroup | null>(null);
  const [joinCount, setJoinCount] = useState<number | null>(null);

  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);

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

      await refreshGroup(settings.currentYear);
    } catch (err) {
      console.error('Failed to load WhatsApp settings:', err);
      setError('Failed to load. Please refresh the page.');
    } finally {
      setLoading(false);
    }
  };

  const refreshGroup = async (year: string) => {
    const g = await getWhatsAppGroup();
    setGroup(g);
    setLink(g?.link || '');
    setName(g?.name || '');
    setJoinCount(null);
    if (g) {
      try {
        setJoinCount(await countWhatsAppJoins(year, g.id));
      } catch (err) {
        console.error('Failed to count joins:', err);
      }
    }
  };

  const flash = (text: string) => {
    setMessage(text);
    setTimeout(() => setMessage(''), 4000);
  };

  const validate = (): boolean => {
    if (!isValidWhatsAppLink(link)) {
      setError('Enter a valid WhatsApp group invite link, e.g. https://chat.whatsapp.com/AbCdEf123456');
      return false;
    }
    return true;
  };

  // Post a NEW group: popup shows again for everyone marked present from now on
  const handlePostNew = async () => {
    if (!currentYear || !user?.email) return;
    setError('');
    if (!validate()) return;

    if (
      group &&
      !confirm(
        'Post this as a NEW group?\n\nEvery student who is marked present from now on will see the Join popup again, even if they joined the old group.'
      )
    ) {
      return;
    }

    setSaving(true);
    try {
      await postNewWhatsAppGroup(link, name, user.email);
      await refreshGroup(currentYear);
      setEditing(false);
      flash('Group posted. Students will see the popup after their next attendance.');
    } catch (err) {
      console.error('Failed to post group:', err);
      setError('Failed to save. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  // Fix link / name of the current group: students who joined are NOT asked again
  const handleUpdateDetails = async () => {
    if (!currentYear) return;
    setError('');
    if (!validate()) return;

    setSaving(true);
    try {
      await updateWhatsAppGroupDetails(link, name);
      await refreshGroup(currentYear);
      setEditing(false);
      flash('Link updated. Students who already joined will not be asked again.');
    } catch (err) {
      console.error('Failed to update group:', err);
      setError('Failed to save. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!currentYear) return;
    if (!confirm('Remove the WhatsApp group?\n\nNo student will see the Join popup any more.')) return;

    setSaving(true);
    setError('');
    try {
      await removeWhatsAppGroup();
      await refreshGroup(currentYear);
      setEditing(false);
      flash('Group removed.');
    } catch (err) {
      console.error('Failed to remove group:', err);
      setError('Failed to remove. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!group) return;
    try {
      await navigator.clipboard.writeText(group.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: ignore */
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#000000] text-white">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p>Loading...</p>
        </div>
      </div>
    );
  }

  const addedOn =
    group?.addedAt && typeof (group.addedAt as any).toDate === 'function'
      ? group.addedAt.toDate().toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';

  const showForm = !group || editing;

  return (
    <div className="min-h-screen relative overflow-hidden bg-[#000000]">
      {/* Background System */}
      <div className="fixed inset-0 bg-gradient-to-br from-[#0a0a0f] via-[#050508] to-[#000000]"></div>
      <div className="fixed top-0 left-0 w-full h-full bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.08),transparent_50%)]"></div>
      <div className="fixed top-0 -left-40 w-[500px] h-[500px] bg-emerald-500/10 rounded-full blur-[110px]"></div>
      <div className="fixed bottom-0 -right-40 w-[500px] h-[500px] bg-purple-500/10 rounded-full blur-[110px]"></div>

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
                    WhatsApp Group
                  </h1>
                  <p className="text-[10px] sm:text-xs text-emerald-400 font-medium">Year {currentYear || 'N/A'}</p>
                </div>
              </div>
              <div className="text-right hidden md:block flex-shrink-0">
                <p className="text-sm text-white/80 max-w-[200px] truncate">{user?.email}</p>
              </div>
            </div>
          </div>
        </header>

        <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6 animate-[fadeInUp_0.7s_ease-out]">
          {/* How it works */}
          <div className="bg-emerald-500/10 border border-emerald-400/20 rounded-3xl p-5 sm:p-6">
            <h2 className="text-base sm:text-lg font-semibold text-emerald-200 mb-2">How it works</h2>
            <ul className="text-sm text-emerald-100/80 space-y-1.5 list-disc pl-5">
              <li>When a student is marked present <strong>after</strong> you post the link, a Join popup appears in their app.</li>
              <li>It keeps appearing every time they open the app until they tap <strong>Join Group</strong>.</li>
              <li>After they tap Join, it never shows again for this group.</li>
              <li><strong>Post as new group</strong> starts this again for everyone. <strong>Update link</strong> only fixes the link.</li>
            </ul>
          </div>

          {error && (
            <div className="px-4 py-3 rounded-2xl bg-red-500/10 border border-red-400/40 text-red-100 text-sm">{error}</div>
          )}
          {message && (
            <div className="px-4 py-3 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 text-emerald-100 text-sm">{message}</div>
          )}

          {/* Current group */}
          {group && !editing && (
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-5 sm:p-8 shadow-2xl">
              <div className="flex items-start justify-between gap-3 mb-4">
                <div className="min-w-0">
                  <p className="text-xs text-white/50 uppercase tracking-wider mb-1">Current group</p>
                  <p className="text-lg sm:text-xl font-semibold text-white truncate">{group.name || 'WhatsApp group'}</p>
                </div>
                <span className="px-2.5 py-1 text-xs font-medium rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 flex-shrink-0">
                  Active
                </span>
              </div>

              <div className="flex items-center gap-2 bg-black/30 border border-white/10 rounded-xl px-3 py-2.5 mb-4">
                <p className="flex-1 min-w-0 text-sm text-white/80 font-mono truncate">{group.link}</p>
                <button
                  onClick={handleCopy}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-white/10 hover:bg-white/20 text-white transition-all flex-shrink-0"
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 mb-6">
                <div className="bg-white/5 border border-white/10 rounded-xl p-3">
                  <p className="text-[11px] text-white/50 mb-1">Posted</p>
                  <p className="text-sm text-white">{addedOn || '—'}</p>
                </div>
                <div className="bg-white/5 border border-white/10 rounded-xl p-3">
                  <p className="text-[11px] text-white/50 mb-1">Students joined</p>
                  <p className="text-sm text-white font-semibold">{joinCount ?? '—'}</p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => {
                    setEditing(true);
                    setError('');
                  }}
                  disabled={saving}
                  className="flex-1 min-w-[140px] px-4 py-2.5 bg-blue-500/20 hover:bg-blue-500/30 border border-blue-500/30 text-blue-100 text-sm font-medium rounded-xl transition-all disabled:opacity-50"
                >
                  Change link
                </button>
                <button
                  onClick={handleRemove}
                  disabled={saving}
                  className="flex-1 min-w-[140px] px-4 py-2.5 bg-red-500/20 hover:bg-red-500/30 border border-red-500/30 text-red-100 text-sm font-medium rounded-xl transition-all disabled:opacity-50"
                >
                  Remove group
                </button>
              </div>
            </div>
          )}

          {/* Add / change form */}
          {showForm && (
            <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-5 sm:p-8 shadow-2xl">
              <h2 className="text-lg sm:text-xl font-semibold text-white mb-5">
                {group ? 'Change group link' : 'Add WhatsApp group'}
              </h2>

              <div className="space-y-4">
                <div>
                  <label htmlFor="wa-name" className="block text-sm font-medium text-white mb-2">
                    Group name <span className="text-white/40 font-normal">(optional, shown in the popup)</span>
                  </label>
                  <input
                    id="wa-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. MegaPlay 2026 Volunteers"
                    maxLength={80}
                    className="w-full bg-white/5 border border-white/20 rounded-2xl px-4 py-3 text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label htmlFor="wa-link" className="block text-sm font-medium text-white mb-2">
                    Invite link <span className="text-red-400">*</span>
                  </label>
                  <input
                    id="wa-link"
                    type="url"
                    inputMode="url"
                    value={link}
                    onChange={(e) => {
                      setLink(e.target.value);
                      setError('');
                    }}
                    placeholder="https://chat.whatsapp.com/..."
                    autoComplete="off"
                    className={`w-full bg-white/5 border rounded-2xl px-4 py-3 text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono text-sm ${
                      link && !isValidWhatsAppLink(link) ? 'border-red-400/60' : 'border-white/20'
                    }`}
                  />
                  <p className="text-xs text-white/50 mt-2">
                    In WhatsApp: open the group → Group info → Invite via link → Copy link.
                  </p>
                </div>

                {group ? (
                  <div className="space-y-2 pt-2">
                    <button
                      onClick={handleUpdateDetails}
                      disabled={saving || !isValidWhatsAppLink(link)}
                      className="w-full px-4 py-3 bg-blue-500/20 hover:bg-blue-500/30 border border-blue-500/30 text-blue-100 font-semibold rounded-2xl transition-all disabled:opacity-50"
                    >
                      {saving ? 'Saving...' : 'Update link (same group)'}
                    </button>
                    <p className="text-[11px] text-white/50 px-1">
                      Use this for a typo or a reset invite link. Students who already joined are not asked again.
                    </p>
                    <button
                      onClick={handlePostNew}
                      disabled={saving || !isValidWhatsAppLink(link)}
                      className="w-full px-4 py-3 bg-gradient-to-r from-emerald-500 to-green-600 hover:from-emerald-600 hover:to-green-700 text-white font-semibold rounded-2xl shadow-lg transition-all disabled:opacity-50"
                    >
                      {saving ? 'Saving...' : 'Post as new group'}
                    </button>
                    <p className="text-[11px] text-white/50 px-1">
                      Use this for a different group. Everyone marked present from now on sees the popup again.
                    </p>
                    <button
                      onClick={() => {
                        setEditing(false);
                        setLink(group.link);
                        setName(group.name || '');
                        setError('');
                      }}
                      disabled={saving}
                      className="w-full px-4 py-2.5 text-sm text-white/60 hover:text-white transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={handlePostNew}
                    disabled={saving || !isValidWhatsAppLink(link)}
                    className="w-full px-4 py-3.5 bg-gradient-to-r from-emerald-500 to-green-600 hover:from-emerald-600 hover:to-green-700 text-white font-semibold rounded-2xl shadow-lg transition-all disabled:opacity-50"
                  >
                    {saving ? 'Saving...' : 'Post group'}
                  </button>
                )}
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
