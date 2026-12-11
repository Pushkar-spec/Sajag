/**
 * Telegram SOS alerts (Settings, when connected to Sajag cloud). The driver shares an invite
 * link; each contact opens it and taps Start once. On an SOS the server messages them with the
 * location, no tap needed on the phone.
 */
import { useEffect, useState } from 'react';
import { telegram } from '../sync/cloud';
import type { Settings } from '../sync/db';

export function TelegramAlerts({ settings }: { settings: Settings }) {
  const [link, setLink] = useState<string | null>(null);
  const [contacts, setContacts] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () =>
    telegram.contacts(settings).then(
      (c) => setContacts(c.map((x) => x.name)),
      (e: Error) => setMsg(e.message),
    );
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.deviceKey]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const share = async (url: string) => {
    const who = settings.driverName || 'me';
    const text = `Sajag SOS alerts: open this link and tap Start to get a Telegram message if ${who} may be asleep or in danger while driving.`;
    if (navigator.share) {
      await navigator.share({ title: 'Sajag SOS alerts', text, url }).catch(() => undefined);
    } else {
      await navigator.clipboard?.writeText(`${text} ${url}`);
      setMsg('Link copied. Paste it in a chat with your contact.');
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded border border-slate-700 p-2">
      <div className="font-semibold">SOS alerts on Telegram</div>
      <p className="text-xs text-slate-400">
        Contacts who open your invite link and tap Start get a Telegram message with your location when an SOS
        fires. No tap is needed on this phone.
      </p>
      <button
        disabled={busy}
        className="rounded bg-sky-700 p-2 disabled:opacity-40"
        onClick={() =>
          run(async () => {
            const r = await telegram.invite(settings);
            setLink(r.url);
          })
        }
      >
        Invite a contact
      </button>
      {link && (
        <div className="flex flex-col gap-2 rounded bg-slate-900 p-2 text-xs">
          <a className="break-all text-sky-300" href={link} target="_blank" rel="noreferrer">
            {link}
          </a>
          <button className="rounded bg-slate-600 p-2 text-sm" onClick={() => void share(link)}>
            Share link
          </button>
          <span className="text-slate-400">Valid for 7 days. Up to 5 contacts.</span>
        </div>
      )}
      <p className="text-xs text-slate-300">
        {contacts == null
          ? 'Checking linked contacts…'
          : contacts.length
            ? `Linked on Telegram: ${contacts.join(', ')}`
            : 'No one linked on Telegram yet.'}{' '}
        <button className="underline" onClick={() => void refresh()}>
          Refresh
        </button>
      </p>
      {!!contacts?.length && (
        <button
          disabled={busy}
          className="rounded bg-slate-700 p-2 text-sm"
          onClick={() =>
            confirm('Stop Telegram SOS alerts for all linked contacts?') &&
            run(async () => {
              await telegram.removeAll(settings);
              setLink(null);
              await refresh();
            })
          }
        >
          Remove all Telegram contacts
        </button>
      )}
      {msg && <p className="text-xs text-amber-300">{msg}</p>}
    </div>
  );
}
