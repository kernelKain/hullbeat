import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiveSessionLog } from '../shared/contracts';
import { drawStripChart, renderStripChartPng, STRIP_HEIGHT, STRIP_WIDTH } from './stripChart';

const base: DiveSessionLog = {
  schemaVersion: '1.0', startedAtIso: '2026-12-23T01:00:00.000Z', durationSec: 138, sectorReached: 3,
  restingBpm: 66, peakDeltaBpm: 14.2, silentRunningGrade: 'A', outcome: 'EXTRACTED',
  track: [
    { t: 0, x: 0, y: 0, ringR: 40, predatorDist: 490 },
    { t: 55, x: 1400, y: 40, ringR: 240, predatorDist: 90 },
    { t: 138, x: 3000, y: 0, ringR: 35, predatorDist: 350 },
  ],
  bioSeries: [
    { t: 0, bpm: 66, breathStd: 0.2, mode: 'FULL_TELEMETRY' },
    { t: 110, bpm: 79, breathStd: null, mode: 'PULSE_ACOUSTIC_DEGRADED' },
    { t: 138, bpm: 70, breathStd: 0.6, mode: 'FULL_TELEMETRY' },
  ],
  events: [{ t: 55, x: 1400, y: 40, type: 'DECOY_WHISPER' }],
};

function surface() {
  const labels: string[] = [];
  const lines: [number, number][] = [];
  const finite = (...values: number[]) => { for (const value of values) expect(Number.isFinite(value)).toBe(true); };
  const ctx = {
    save() {}, restore() {}, beginPath() {}, closePath() {}, stroke() {}, fill() {}, clip() {},
    setLineDash: (values: number[]) => finite(...values),
    translate: finite,
    fillRect: finite, strokeRect: finite, rect: finite, arc: finite,
    moveTo(x: number, y: number) { finite(x, y); lines.push([x, y]); },
    lineTo(x: number, y: number) { finite(x, y); lines.push([x, y]); },
    measureText(text: string) { return { width: text.length * 8 }; },
    fillText(text: string, x: number, y: number) { finite(x, y); labels.push(text); },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, labels, lines };
}

afterEach(() => vi.unstubAllGlobals());

describe('stripChart', () => {
  it('labels assisted exports and uses the actual mission gate total', () => {
    const { ctx, labels } = surface();
    drawStripChart(ctx, { ...base, levelId: 3, assisted: true,
      composure: { grade: 'A', calmSeconds: 90, silentGates: 4, voiceCaches: 1, deepEchoPings: 1, deadSilentUses: 0 } });
    expect(labels.join(' ')).toContain('GATES 4/5');
    expect(labels.join(' ')).toContain('UNRANKED');
  });
  it('renders a full run with actual canyon geometry, event legends, summary, and telemetry labels', () => {
    const { ctx, labels, lines } = surface();
    drawStripChart(ctx, base);
    expect(labels).toEqual(expect.arrayContaining([
      'HULLBEAT // NAVAL SONAR STRIP CHART', 'SILENT RUNNING GRADE', 'A', 'EXTRACTED',
      'THE SHELF', 'THE NARROWS', 'HADAL GATE', 'RESTING 66 BPM', 'PEAK +14.2 ΔBPM',
      'PING', 'DECOY WHISPER', 'DEGRADED', 'CLOSE CALL', 'BREACH', 'PULSE + ACOUSTIC',
    ]));
    expect(lines.length).toBeGreaterThan(100);
    expect(labels).not.toContain('FIXTURE SIMULATION');
  });

  it.each(['ABORTED', 'HULL_BREACH', 'O2_DEPLETED'] as const)('renders %s for a zero-duration run without non-finite coordinates', (outcome) => {
    const { ctx, labels } = surface();
    drawStripChart(ctx, {
      ...base, outcome, track: [], durationSec: 0, restingBpm: null,
      bioSeries: [{ t: 0, bpm: null, breathStd: null, mode: 'IDLE' }], events: [],
    }, { synthetic: true });
    expect(labels).toContain(outcome.replaceAll('_', ' '));
    expect(labels).toContain('FIXTURE SIMULATION');
    expect(labels.join(' ')).not.toContain('NaN');
  });

  it('renders the export at the exact 1600 × 900 canvas size as image/png', () => {
    const { ctx, labels } = surface();
    const canvas = { width: 0, height: 0, getContext: vi.fn(() => ctx), toDataURL: vi.fn(() => 'data:image/png;base64,fixture') };
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
    const log: DiveSessionLog = {
      ...base, composure: { grade: 'A', calmSeconds: 81, silentGates: 2, voiceCaches: 1, deepEchoPings: 1, deadSilentUses: 1 },
    };
    expect(renderStripChartPng(log, { synthetic: true })).toBe('data:image/png;base64,fixture');
    expect([canvas.width, canvas.height, STRIP_WIDTH, STRIP_HEIGHT]).toEqual([1600, 900, 1600, 900]);
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/png');
    expect(labels).toContain('FIXTURE SIMULATION');
    expect(labels).toContain('COMPOSURE');
    expect(labels).toContain('CALM 81s · GATES 2/3 · CACHES 1/3 · ECHO 1 · DEAD SILENT 1');
  });
});
