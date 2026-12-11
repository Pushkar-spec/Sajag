/** App shell: routes between onboarding, home, drive, replay and summary screens. */
import { useEffect, useState } from 'react';
import { loadSettings, saveSettings, type Settings } from '../sync/db';
import { startSync } from '../sync/cloud';
import type { TripSummary } from '../types';
import { getTripIntelligence } from '../sync/db';
import type { TripIntelligence } from '../intelligence/tripIntelligence';
import type { SignalSource } from '../sources/SampleBus';
import { Onboarding } from './Onboarding';
import { Home, type DriverChoice } from './Home';
import { ProfilePage } from './ProfilePage';
import { DriveScreen } from './DriveScreen';
import { ReplaySetup } from './ReplaySetup';
import { SummaryScreen } from './SummaryScreen';

type Route =
  | { name: 'loading' }
  | { name: 'onboarding' }
  | { name: 'home' }
  | { name: 'drive'; source: SignalSource; driver: DriverChoice }
  | { name: 'replay' }
  | { name: 'profiles' }
  | { name: 'summary'; summary: TripSummary; report?: unknown; intelligence?: TripIntelligence | null };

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
          onStart={(source, driver) => setRoute({ name: 'drive', source, driver })}
          onReplay={() => setRoute({ name: 'replay' })}
          onProfiles={() => setRoute({ name: 'profiles' })}
          onEditConsent={() => setRoute({ name: 'onboarding' })}
          onOpenTrip={(summary) => {
            setRoute({ name: 'summary', summary });
            void getTripIntelligence(summary.tripId)
              .then((intelligence) => intelligence && setRoute({ name: 'summary', summary, intelligence }))
              .catch(() => undefined);
          }}
        />
      );
    case 'profiles':
      return (
        <ProfilePage
          activeId={settings?.activeBaselineProfileId ?? null}
          onBack={() => setRoute({ name: 'home' })}
        />
      );
    case 'replay':
      return (
        <ReplaySetup
          // A replay never learns: the active profile is only used to compare.
          onStart={(source) =>
            setRoute({
              name: 'drive',
              source,
              driver: {
                baselineProfileId: settings?.activeBaselineProfileId ?? null,
                driverConfirmed: false,
              },
            })
          }
          onBack={() => setRoute({ name: 'home' })}
        />
      );
    case 'drive':
      return (
        <DriveScreen
          source={route.source}
          settings={settings!}
          driver={route.driver}
          onSettings={(s) => void save(s)}
          onEnd={(summary, report, intelligence) =>
            setRoute(summary ? { name: 'summary', summary, report, intelligence } : { name: 'home' })
          }
        />
      );
    case 'summary':
      return (
        <SummaryScreen
          summary={route.summary}
          report={route.report}
          intelligence={route.intelligence ?? null}
          onDone={() => setRoute({ name: 'home' })}
        />
      );
  }
}
