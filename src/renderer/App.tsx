import { DEFAULT_CONSENT_CONFIG } from '../shared/contracts';

export function App() {
  const telemetryDefault = DEFAULT_CONSENT_CONFIG.enableTelemetry ? 'ON' : 'OFF';
  return (
    <div className="hullbeat-shell">
      <main className="hullbeat-cavity">
        <h1>HULLBEAT</h1>
        <p>
          Workspace scaffold active. No camera capture runs before explicit consent.
          SmartSpectra SDK telemetry defaults to {telemetryDefault}.
        </p>
        <p>
          Non-medical interactive stealth game. Live sensor bridge connects in Step S2 (EP-01).
        </p>
      </main>
    </div>
  );
}
