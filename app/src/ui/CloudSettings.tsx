/** Optional Sajag cloud: connect this phone, link family / fleet, sync status, erase. */
import { useState } from 'react';
import { connectDevice, eraseCloudData, isConnected, linkViewer, syncNow, syncStatus } from '../sync/cloud';
import type { Settings } from '../sync/db';
import { TelegramAlerts } from './TelegramAlerts';

export function CloudSettings({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
}) {
  const [url, setUrl] = useState(settings.backendUrl ?? import.meta.env.VITE_API_URL ?? '');
  const [fleetCode, setFleetCode] = useState('');
  const [invite, setInvite] = useState('');
  const [kind, setKind] = useState<'family' | 'fleet'>('family');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg(await fn());
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!isConnected(settings)) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-slate-400">
          Optional. Shares trip scores and events (never video) so family or a fleet manager can see trends
          and receive SOS alerts.
        </p>
        <input
          className="rounded bg-slate-700 p-2"
          placeholder="https://your-sajag-server"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <input
          className="rounded bg-slate-700 p-2"
          placeholder="Fleet code (optional)"
          value={fleetCode}
          onChange={(e) => setFleetCode(e.target.value)}
        />
        <button
          disabled={busy || !url}
          className="rounded bg-emerald-600 p-2 disabled:opacity-40"
          onClick={() =>
            run(async () => {
              const next = await connectDevice(settings, url, fleetCode);
              onChange(next);
              return 'Connected.';
            })
          }
        >
          Connect this phone
        </button>
        {msg && <p className="text-xs text-amber-300">{msg}</p>}
      </div>
    );
  }

  const st = syncStatus();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-slate-400">
        Connected to {settings.backendUrl}.{' '}
        {st?.lastError
          ? `Last sync failed (${st.lastError}); retrying.`
          : st?.lastSyncAt
            ? `Last sync ${new Date(st.lastSyncAt).toLocaleTimeString()}.`
            : 'Waiting for first sync.'}
      </p>
      <div className="flex gap-2">
        <select
          className="rounded bg-slate-700 p-2"
          value={kind}
          onChange={(e) => setKind(e.target.value as 'family' | 'fleet')}
        >
          <option value="family">Family</option>
          <option value="fleet">Fleet</option>
        </select>
        <input
          className="min-w-0 flex-1 rounded bg-slate-700 p-2"
          placeholder="Invite code"
          value={invite}
          onChange={(e) => setInvite(e.target.value)}
        />
      </div>
      <button
        disabled={busy || !invite}
        className="rounded bg-slate-600 p-2 disabled:opacity-40"
        onClick={() =>
          run(async () => {
            await linkViewer(settings, kind, invite);
            setInvite('');
            return `Linked with ${kind}. They can now see your trip scores and SOS alerts.`;
          })
        }
      >
        Link
      </button>
      <TelegramAlerts settings={settings} />
      <button className="rounded bg-slate-600 p-2" onClick={() => syncNow()}>
        Sync now
      </button>
      <button
        disabled={busy}
        className="rounded bg-red-800 p-2"
        onClick={() =>
          confirm('Delete this phone and all its trips from the server?') &&
          run(async () => {
            onChange(await eraseCloudData(settings));
            return 'Deleted from the server. Trips on this phone are kept.';
          })
        }
      >
        Delete my data from the server
      </button>
      {msg && <p className="text-xs text-amber-300">{msg}</p>}
    </div>
  );
}
