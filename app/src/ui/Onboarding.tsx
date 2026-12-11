/** First-run consent: what is processed on the phone, what is shared, language, emergency contact. */
import { useState } from 'react';
import { LANGUAGE_NAMES } from '../config/i18n';
import type { Settings } from '../sync/db';
import type { Language } from '../types';

export function Onboarding({ initial, onDone }: { initial: Settings | null; onDone: (s: Settings) => void }) {
  const [language, setLanguage] = useState<Language>(initial?.language ?? 'en');
  const [driverName, setDriverName] = useState(initial?.driverName ?? '');
  const [contact, setContact] = useState(initial?.emergencyContact ?? '');
  const [service, setService] = useState(initial?.emergencyService ?? '');
  const [agree, setAgree] = useState(!!initial);

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col gap-5 p-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-white">
          Sajag<span className="text-cyan-300">.</span>
        </h1>
        <p className="text-slate-300">
          Your AI co-driver. It watches for tiredness and risky driving and warns you in time.
        </p>
      </div>

      <section className="glass rounded-2xl p-4 text-sm leading-relaxed">
        <h2 className="mb-2 font-semibold text-slate-100">What Sajag does with your data</h2>
        <ul className="list-disc space-y-1 pl-5 text-slate-300">
          <li>
            The front camera and motion sensors are processed <b>only on this phone</b>.
          </li>
          <li>
            <b>Video and images never leave the phone</b> and are not recorded unless you turn on recording
            yourself.
          </li>
          <li>
            Only scores, event types, time, speed and rough location (about 100 m) are saved, so you can see
            trip reports.
          </li>
          <li>Sharing with family or a fleet is optional and can be turned off at any time.</li>
          <li>Never set up or test Sajag while driving. Mount the phone before you start.</li>
        </ul>
      </section>

      <label className="flex flex-col gap-1 text-sm">
        Language for voice alerts
        <select
          className="glass rounded-xl p-3"
          value={language}
          onChange={(e) => setLanguage(e.target.value as Language)}
        >
          {(Object.keys(LANGUAGE_NAMES) as Language[]).map((l) => (
            <option key={l} value={l}>
              {LANGUAGE_NAMES[l]}
              {l === 'kn' ? ' (voice in English for now)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Your name (optional)
        <input
          className="glass rounded-xl p-3"
          value={driverName}
          maxLength={60}
          onChange={(e) => setDriverName(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Emergency contact phone (optional, used for the SOS text message)
        <input
          className="glass rounded-xl p-3"
          type="tel"
          value={contact}
          onChange={(e) => setContact(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Ambulance / emergency service number (optional)
        <input
          className="glass rounded-xl p-3"
          type="tel"
          value={service}
          onChange={(e) => setService(e.target.value)}
        />
        <span className="text-xs text-slate-400">
          Shown as Text and Call buttons in an SOS. Sajag never dials or texts it by itself. For a demo, use a
          teammate&apos;s number, not 108 or 112.
        </span>
      </label>

      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 h-5 w-5"
          checked={agree}
          onChange={(e) => setAgree(e.target.checked)}
        />
        I understand how Sajag uses the camera and sensors, and I agree.
      </label>

      <button
        disabled={!agree}
        className="rounded-full bg-white p-4 text-lg font-bold text-[#0b1640] disabled:opacity-40"
        onClick={() =>
          onDone({
            consentAt: initial?.consentAt ?? new Date().toISOString(),
            language,
            driverName: driverName.trim(),
            emergencyContact: contact.trim(),
            emergencyService: service.trim(),
            simulatedSpeedKmh: initial?.simulatedSpeedKmh ?? null,
            showDebug: initial?.showDebug ?? false,
            eyeModel: initial?.eyeModel,
            allowReplaySos: initial?.allowReplaySos,
            backendUrl: initial?.backendUrl ?? null,
            deviceId: initial?.deviceId ?? null,
            deviceKey: initial?.deviceKey ?? null,
          })
        }
      >
        Continue
      </button>
    </div>
  );
}
