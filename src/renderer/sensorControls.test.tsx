import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CommsDock } from './CommsDock';
import { FixtureDive } from './fixtureDive';
import { TelemetryRail } from './TelemetryRail';

describe('sensor controls', () => {
  it('never advertises F as a ranked control', () => {
    const view = new FixtureDive(1, 1).tick(0, { x: 0, y: 0 });
    const noop = () => {};
    const render = (assistActive: boolean) => renderToStaticMarkup(
      <TelemetryRail view={view} assistActive={assistActive} controlsDisabled={false} preview={false} use3D
        onPing={noop} onWhisper={noop} onTorpedo={noop} onFlare={noop} onPreview={noop} onCamera={noop}
        onHold={noop} onRelease={noop} onTap={noop} />,
    );
    expect(render(false)).not.toContain('<kbd>F</kbd>');
    expect(render(true)).toContain('<kbd>F</kbd>');
  });

  it('keeps the active biometric requirement visible during competing alerts', () => {
    const { dive } = new FixtureDive(1, 1).tick(0, { x: 0, y: 0 });
    const gate = dive.listeningGates[0]!;
    const html = renderToStaticMarkup(<CommsDock dive={{ ...dive, activeGateId: gate.id }}
      message={{ kind: 'DANGER', title: 'CONTACT', body: 'Evade', tone: 'danger' }} />);
    expect(html).toContain('VOICE');
    expect(html).toContain('role="progressbar"');
  });
});
