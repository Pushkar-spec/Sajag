import { useState } from 'react';
import { Api } from './api';

export function Login({ onLogin }: { onLogin: (c: { url: string; token: string }) => void }) {
  const [url, setUrl] = useState(import.meta.env.VITE_API_URL ?? 'http://localhost:8000');
  const [token, setToken] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await new Api(url, token.trim()).drivers();
      onLogin({ url, token: token.trim() });
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="mx-auto mt-24 flex max-w-sm flex-col gap-3 rounded-2xl bg-white p-6 shadow"
    >
      <h1 className="text-2xl font-bold text-emerald-700">Sajag dashboard</h1>
      <p className="text-sm text-slate-600">
        Sign in with the viewer token from your fleet or family invite.
      </p>
      <label className="flex flex-col gap-1 text-sm">
        Server
        <input className="rounded border p-2" value={url} onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Viewer token
        <input
          className="rounded border p-2"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </label>
      {err && <p className="text-sm text-red-700">{err}</p>}
      <button
        disabled={busy || !token}
        className="rounded bg-emerald-600 p-2 font-semibold text-white disabled:opacity-50"
      >
        Sign in
      </button>
    </form>
  );
}
