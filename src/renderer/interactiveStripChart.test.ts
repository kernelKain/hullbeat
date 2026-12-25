import { describe, expect, it } from 'vitest';
import type { DiveEvent, DiveEventType, DiveSessionLog } from '../shared/contracts';
import { createSampleDiveLog } from './diveRecorder';
import { CHART_LEGEND, chartHit, chartTime, chartX, nearestSample, panTimeline, zoomTimeline } from './interactiveStripChart';
import { getDebriefNavigation } from './debriefNavigation';

const full = { start: 0, zoom: 1 };
const plot = { left: 30, right: 430 };

describe('interactive strip chart', () => {
  it('clamps zoom, preserves the cursor timestamp, and limits panning to the data', () => {
    const original = zoomTimeline(full, 2, 0.75, 100);
    expect(original).toEqual({ start: 37.5, zoom: 2 });
    const expanded = zoomTimeline(original, 9, 0.25, 100);
    expect(expanded.zoom).toBe(4);
    expect(chartTime(130, expanded, 100, plot)).toBe(chartTime(130, original, 100, plot));
    expect(chartX(chartTime(130, expanded, 100, plot), expanded, 100, plot)).toBeCloseTo(130);
    expect(panTimeline(expanded, 500, 100, 400).start).toBeLessThan(expanded.start);
    expect(panTimeline(expanded, 1000, 100, 400)).toEqual({ zoom: 4, start: 0 });
    expect(panTimeline(expanded, -1000, 100, 400)).toEqual({ zoom: 4, start: 75 });
    expect(zoomTimeline(expanded, 0, 0.25, 100)).toEqual(full);
  });

  it('snaps to recorded route and bio samples and gives nearby event pins precedence only on the pin row', () => {
    const log = createSampleDiveLog();
    const { track, bioSeries } = log;
    expect(nearestSample(track, 9.25)?.t).toBe(9);
    expect(nearestSample(bioSeries, 9.27)?.t).toBe(9.5);
    expect(nearestSample([], 20)).toBeNull();
    const degraded = { t: 28.45, x: 610, y: 21, type: 'DEGRADED' } satisfies DiveEvent;
    const withClustering = { ...log, events: [log.events[0]!, degraded] };
    const x = chartX(28.45, full, log.durationSec, plot);
    const result = chartHit(withClustering, full, plot, x, true);
    expect(result).toMatchObject({ t: 28.45, event: degraded, track: { t: 28.5 }, bio: { t: 28.5 } });
    expect(chartHit(withClustering, full, plot, x, false)).toMatchObject({ t: 28.5, event: null });
    expect(chartHit(withClustering, full, plot, x + 18, true).event).toBeNull();
    const ended = { ...log, durationSec: 400 };
    expect(chartHit(ended, full, plot, 425, false)).toMatchObject({ track: null, bio: null });
  });

  it('explains all event pins and metric curves in gameplay terms', () => {
    const eventCopy: Record<DiveEventType, RegExp> = {
      PING: /revealed nearby terrain/, DECOY_WHISPER: /draw the Leviathan/,
      DEGRADED: /keyboard controls/, CLOSE_CALL: /within 95 m/, BREACH: /hull or oxygen/,
      CHECKPOINT: /saved the sub/, SILENT_GATE: /without an alarm/,
    };
    for (const [type, pattern] of Object.entries(eventCopy)) {
      expect(CHART_LEGEND[type as DiveEventType].description).toMatch(pattern);
    }
    expect(CHART_LEGEND.ROUTE.description).toMatch(/distance traveled/);
    expect(CHART_LEGEND.ALTITUDE.description).toMatch(/sub climbed or dived/);
    expect(CHART_LEGEND.ACOUSTIC.description).toMatch(/larger ring/);
    expect(CHART_LEGEND.PULSE.description).toMatch(/starting baseline/);
    expect(CHART_LEGEND.BREATH.description).toMatch(/lower values/);
  });
});

describe('debrief navigation', () => {
  function dive(levelId: 1 | 2 | 3, difficulty: DiveSessionLog['difficulty'] = 'tryhard', outcome: DiveSessionLog['outcome'] = 'EXTRACTED') {
    return { levelId, difficulty, outcome };
  }
  it('suggests the next difficulty after extraction and stops at Touch Grass', () => {
    expect(getDebriefNavigation(dive(1, 'casual'), true, false)).toEqual({
      replay: 1, difficulty: 'casual', nextDifficulty: 'tryhard', topDifficultyCleared: false, launch: 'fixture',
    });
    expect(getDebriefNavigation(dive(2, 'tryhard'), false, true)).toEqual({
      replay: 2, difficulty: 'tryhard', nextDifficulty: 'no_mercy', topDifficultyCleared: false, launch: 'fast',
    });
    expect(getDebriefNavigation(dive(3, 'touch_grass'), false, false)).toEqual({
      replay: 3, difficulty: 'touch_grass', nextDifficulty: null, topDifficultyCleared: true, launch: 'approval',
    });
    expect(getDebriefNavigation(dive(2, 'no_mercy', 'ABORTED'), false, false)).toEqual({
      replay: 2, difficulty: 'no_mercy', nextDifficulty: null, topDifficultyCleared: false, launch: 'approval',
    });
    expect(getDebriefNavigation({ outcome: 'EXTRACTED' }, true, false).nextDifficulty).toBeNull();
  });
});
