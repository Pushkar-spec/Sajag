/** App shell: routes between onboarding, home, drive, replay and summary screens. */
import { useEffect, useState } from 'react';
import { loadSettings, saveSettings, type Settings } from '../sync/db';
import { startSync } from '../sync/cloud';
import type { TripSummary } from '../types';
import type { SignalSource } from '../sources/SampleBus';
import { Onboarding } from './Onboarding';
import { Home } from './Home';
import { DriveScreen } from './DriveScreen';
import { ReplaySetup } from './ReplaySetup';
import { SummaryScreen } from './SummaryScreen';

type Route =
  | { name: 'loading' }
  | { name: 'onboarding' }
  | { name: 'home' }
  | { name: 'drive'; source: SignalSource }
  | { name: 'replay' }
  | { name: 'summary'; summary: TripSummary; report?: unknown };

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [route, setRoute] = useState<Route>({ name: 'loading' });

  useEffect(() => {
    loadSettings()
      .then((s) => {
        if (s) {
          setSettings(s);
          startSync(s);
          setRoute({ name: 'home' });
        } else setRoute({ name: 'onboarding' });
      })
      .catch(() => setRoute({ name: 'onboarding' }));
  }, []);

  const save = async (s: Settings) => {
    await saveSettings(s);
    setSettings(s);
    startSync(s);
  };

  switch (route.name) {
    case 'loading':
      return <div className="flex h-full items-center justify-center text-slate-400">Loading…</div>;
    case 'onboarding':
      return (
        <Onboarding
          initial={settings}
          onDone={async (s) => {
            await save(s);
            setRoute({ name: 'home' });
          }}
        />
      );
    case 'home':
      return (
        <Home
          settings={settings!}
          onSettings={save}
          onStart={(source) => setRoute({ name: 'drive', source })}
          onReplay={() => setRoute({ name: 'replay' })}
          onEditConsent={() => setRoute({ name: 'onboarding' })}
          onOpenTrip={(summary) => setRoute({ name: 'summary', summary })}
        />
      );
    case 'replay':
      return (
        <ReplaySetup
          onStart={(source) => setRoute({ name: 'drive', source })}
          onBack={() => setRoute({ name: 'home' })}
        />
      );
    case 'drive':
      return (
        <DriveScreen
          source={route.source}
          settings={settings!}
          onEnd={(summary, report) =>
            setRoute(summary ? { name: 'summary', summary, report } : { name: 'home' })
          }
        />
      );
    case 'summary':
      return (
        <SummaryScreen
          summary={route.summary}
          report={route.report}
          onDone={() => setRoute({ name: 'home' })}
        />
      );
  }
}
