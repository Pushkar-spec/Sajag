/** Sajag fleet / family dashboard shell: sign-in, SOS feed, drivers and hotspots views. */
import { useEffect, useMemo, useState } from 'react';
import { Api } from './api';
import { Login } from './Login';
import { SosFeed } from './SosFeed';
import { DriversView } from './DriversView';
import { HotspotsMap } from './HotspotsMap';

const STORE = 'sajag-dashboard';

export default function App() {
  const [creds, setCreds] = useState<{ url: string; token: string } | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(STORE) ?? 'null');
    } catch {
      return null;
    }
  });
  const [tab, setTab] = useState<'drivers' | 'hotspots'>('drivers');
  const api = useMemo(() => (creds ? new Api(creds.url, creds.token) : null), [creds]);

  useEffect(() => {
    if (creds) localStorage.setItem(STORE, JSON.stringify(creds));
    else localStorage.removeItem(STORE);
  }, [creds]);

  if (!api) return <Login onLogin={setCreds} />;

  return (
    <div className="mx-auto flex min-h-full max-w-6xl flex-col gap-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-emerald-700">Sajag</h1>
          <p className="text-sm text-slate-600">Fleet and family safety dashboard</p>
        </div>
        <nav className="flex gap-1 rounded-lg bg-slate-200 p-1 text-sm">
          {(['drivers', 'hotspots'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`rounded-md px-4 py-1.5 ${tab === t ? 'bg-white font-semibold shadow' : 'text-slate-600'}`}
            >
              {t === 'drivers' ? 'Drivers' : 'Harsh-braking hotspots'}
            </button>
          ))}
        </nav>
        <button className="text-sm text-slate-600 underline" onClick={() => setCreds(null)}>
          Sign out
        </button>
      </header>
      <SosFeed api={api} />
      {tab === 'drivers' ? <DriversView api={api} /> : <HotspotsMap api={api} />}
      <footer className="pt-4 text-center text-xs text-slate-500">
        Sajag shares scores and events only. Video and images never leave the driver&apos;s phone.
      </footer>
    </div>
  );
}
