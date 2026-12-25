import { ArrowLeft, ArrowRight, Check, ChevronRight, Crosshair, Radar, RotateCcw, Video } from 'lucide-react';
import { useState } from 'react';
import {
  CAMPAIGN_LEVELS, countClearedLevels, getBestGrades, LEVEL_IDS,
  type CampaignLevel, type CampaignProgress, type LevelId,
} from '../engine/campaign';
import { DIFFICULTIES, DIFFICULTY_IDS, type DifficultyId } from '../engine/difficulty';
import type { SensorErrorEvent } from '../shared/contracts';
import { describeSensorError } from './consentHelpers';
import { hasAnySavedGrades, type MissionMode } from './levelSelect';
import './levelSelect.css';

interface LevelSelectScreenProps {
  progress: CampaignProgress;
  difficulty: DifficultyId;
  assistMode?: boolean;
  onAssistModeChange?: (enabled: boolean) => void;
  liveApproved: boolean;
  starting: boolean;
  fastLaunch: boolean;
  recommendedLevel?: LevelId | null;
  sensorError: Pick<SensorErrorEvent, 'code' | 'message'> | null;
  onDifficultyChange: (difficulty: DifficultyId) => void;
  onLaunch: (id: LevelId, mode: MissionMode, difficulty: DifficultyId) => void;
  onBack: () => void;
  onReset: () => void;
}

const BRIEFS = {
  1: { biome: 'Twilight reef', threats: ['Depth mines', 'Bio-Lock Iris'], skills: ['Calm pulse', 'Steady breath'] },
  2: { biome: 'Wreck field', threats: ['Searchlight', 'Blackout', 'Sonic Seal Vaults'], skills: ['Dead Silent', 'Visual speech', 'Eye shutter'] },
  3: { biome: 'Volcanic trench', threats: ['Faster Leviathan', 'Wider sweeps', 'Two blackouts'], skills: ['Dead Silent', 'Eye shutter', 'Pulse control'] },
} as const;

function MissionPlot({ level }: { level: CampaignLevel }) {
  const routeY = 25 + 17 * level.id;
  const x = (distance: number) => 21 + (distance / level.lengthM) * 362;
  return <div className="mission-plot">
    <svg viewBox="0 0 400 122" preserveAspectRatio="none" aria-hidden="true">
      <path className="mission-plot-bed" d={`M0 111 Q60 ${routeY + 9} 110 86 T205 109 T313 ${routeY + 14} T400 101 V122 H0Z`} />
      <path className="mission-plot-route" d={`M21 ${routeY} Q93 ${routeY - 33} 155 ${routeY - 4} T270 ${routeY - 4} T383 ${routeY - 7}`} />
      {level.checkpointXs.map(distance => <path key={distance} className="mission-plot-buoy"
        d={`M${x(distance)} 54 v56 m-4 -11 l4 -4 4 4 -4 4Z`} />)}
      <circle className="mission-plot-start" cx="21" cy={routeY} r="3" />
      <circle className="mission-plot-start" cx="383" cy={routeY - 7} r="3" />
    </svg>
    <span>{BRIEFS[level.id].biome}</span>
    <Crosshair size={14} aria-hidden="true" />
  </div>;
}

export function LevelSelectScreen({
  progress, difficulty, assistMode = false, onAssistModeChange, liveApproved, starting, fastLaunch, recommendedLevel, sensorError,
  onDifficultyChange, onLaunch, onBack, onReset,
}: LevelSelectScreenProps) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetNotice, setResetNotice] = useState(false);
  const spec = DIFFICULTIES[difficulty];
  const clearedOnDiff = countClearedLevels(progress, difficulty);
  const anySaved = hasAnySavedGrades(progress);
  const guidance = sensorError ? describeSensorError(sensorError.code, sensorError.message) : null;
  return <main className="mission-shell" aria-labelledby="mission-title">
    <div className="mission-frame">
      <header className="mission-top">
        <button type="button" className="mission-back" onClick={onBack} disabled={starting}>
          <ArrowLeft size={16} aria-hidden="true" /> Pre-dive manifest
        </button>
        <span className="mission-call-sign"><Radar size={16} aria-hidden="true" /> HULLBEAT / HB–02</span>
        <span className="mission-authorization">{liveApproved ? 'LIVE AUTHORIZED' : 'CAMERA OFF'}</span>
      </header>
      <section className="mission-hero" aria-label="Campaign briefing">
        <svg className="mission-hero-chart" viewBox="0 0 1080 220" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <g fill="none">
            <path className="mission-contours" d="M285 240Q390 104 535 162T736 123T1140 67M280 217Q393 87 535 145T736 106T1140 50M307 174Q405 66 548 126T744 88T1120 31M363 139Q441 38 567 105T760 70T1110 14M419 112Q469 18 586 84T776 51T1100 -4" />
            <path className="mission-contours" d="M497 240Q579 192 665 211T834 164T1110 128M454 236Q575 168 645 192T817 147T1110 110M441 215Q555 150 640 173T814 130T1110 93" />
            <circle className="mission-range" cx="842" cy="104" r="36" /><circle className="mission-range" cx="842" cy="104" r="64" />
            <circle className="mission-range" cx="842" cy="104" r="92" /><path className="mission-range" d="M842 0V220M723 104H972" />
            <path className="mission-dive-line" d="M594 47Q711 41 754 95T842 104T963 163L1028 185" />
          </g>
          <g className="mission-sub-mark" transform="translate(842 104) rotate(20)">
            <path d="M-24 0Q-13-13 10-8L30 0 10 8Q-13 13-24 0Z" />
            <path d="M-19-4l-7-7h-4v22h4l7-7m16-13v-8h11l8 10" />
          </g>
        </svg>
        <div className="mission-brief">
          <p className="mission-kicker"><i /> 02 / CAMPAIGN BRIEFING</p>
          <h1 id="mission-title">Mission Select</h1>
          <p>All three routes are open. Choose your difficulty and drop straight into the trench.</p>
        </div>
        <span className="mission-hero-coordinate">SEABED SURVEY <span>■</span> TRENCH / 03</span>
      </section>
      <section className="mission-difficulty" aria-label="Difficulty selector">
        <div className="mission-difficulty-head">
          <span>DIFFICULTY</span>
          <span>{spec.hull} HULL · {spec.retries} {spec.retries === 1 ? 'RETRY' : 'RETRIES'} · {spec.signalsPerGate} {spec.signalsPerGate === 1 ? 'SIGNAL' : 'SIGNALS'}/GATE</span>
        </div>
        <div className="mission-difficulty-steps" role="radiogroup" aria-label="Difficulty mode">
          {DIFFICULTY_IDS.map((id) => {
            const selected = id === difficulty;
            return <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected}
              className="mission-difficulty-btn"
              data-difficulty={id}
              data-selected={selected}
              disabled={starting}
              onClick={() => onDifficultyChange(id)}
            >
              {DIFFICULTIES[id].label}
            </button>;
          })}
        </div>
        <p className="mission-difficulty-warning" data-difficulty={difficulty} role="status">{spec.warning}</p>
        {onAssistModeChange && <label className="mission-assist-toggle">
          <input type="checkbox" checked={assistMode} onChange={(e) => onAssistModeChange(e.currentTarget.checked)} />
          <span>Assist Mode (keyboard F / Space substitutes for voice &amp; eyes — marks run <strong>ASSISTED · UNRANKED</strong>)</span>
        </label>}
      </section>
      <div className="mission-index">
        <span>ROUTE DIRECTORY · {spec.label.toUpperCase()}</span>
        <span>{clearedOnDiff} / 3 CLEARED</span>
      </div>
      {guidance && <p className="mission-error" role="alert"><strong>{guidance.title}</strong> — {guidance.detail} {guidance.action}</p>}
      <div className="mission-grid">
        {LEVEL_IDS.map(id => {
          const level = CAMPAIGN_LEVELS[id];
          const best = getBestGrades(progress, id, difficulty);
          const brief = BRIEFS[id];
          return <article key={id} className="mission-card" data-level={id} aria-labelledby={`mission-level-${id}`}>
            <MissionPlot level={level} />
            <div className="mission-card-body">
              <div className="mission-ident">
                <span>LEVEL 0{id} <b>{spec.label}</b></span>
                <span className="mission-card-status">
                  {best
                    ? <><Check size={14} aria-hidden="true" /> Cleared</>
                    : <><Crosshair size={13} aria-hidden="true" /> Open</>}
                </span>
              </div>
              <h2 id={`mission-level-${id}`}>{level.name}</h2>
              {id === recommendedLevel && <p className="mission-range-copy">SELECTED FROM DEBRIEF</p>}
              <p className="mission-range-copy">{level.lengthM.toLocaleString('en-US')} m <span>·</span> {level.checkpointXs.length} checkpoints</p>
              <dl className="mission-intel">
                <div><dt>Threats</dt><dd>{brief.threats.join(' · ')}</dd></div>
                <div><dt>Skills</dt><dd>{brief.skills.join(' · ')}</dd></div>
              </dl>
              <dl className="mission-grades">
                <div><dt>Best Silent Running</dt><dd>{best?.silentRunning ?? '—'}</dd></div>
                <div><dt>Best Composure</dt><dd>{best?.composure ?? '—'}</dd></div>
              </dl>
              <div className="mission-card-actions">
                {liveApproved && <button type="button" className="mission-live" disabled={starting}
                  aria-label={`${fastLaunch ? 'Fast Launch' : 'Launch Live Dive'}: ${level.name} (${spec.label})`}
                  onClick={() => onLaunch(id, 'live', difficulty)}>
                  <Video size={15} aria-hidden="true" />{starting ? 'Opening…' : fastLaunch ? 'Fast Launch' : 'Live Dive'}
                </button>}
                <button type="button" className="mission-fixture" disabled={starting}
                  aria-label={`Launch Offline Fixture: ${level.name} (${spec.label})`}
                  onClick={() => onLaunch(id, 'fixture', difficulty)}>
                  <Radar size={15} aria-hidden="true" /> Offline Fixture <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          </article>;
        })}
      </div>
      <footer className="mission-footer">
        <div>
          <strong>{liveApproved ? 'Camera activates only when you launch a live dive.' : 'Offline Fixture does not use the camera.'}</strong>
          <p>Best grades are saved per route and difficulty on this device. Offline Fixture and Assist runs are unranked.</p>
          {resetNotice && <p role="status">Saved grades cleared. All three levels remain open.</p>}
        </div>
        {confirmReset ? <div className="mission-reset" role="group" aria-label="Confirm campaign progress reset">
          <button type="button" onClick={() => setConfirmReset(false)} disabled={starting}>Cancel</button>
          <button type="button" onClick={() => { onReset(); setConfirmReset(false); setResetNotice(true); }} disabled={starting}>
            Confirm reset <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div> : <button type="button" className="mission-reset-button" disabled={starting || !anySaved}
          onClick={() => { setResetNotice(false); setConfirmReset(true); }}>
          <RotateCcw size={15} aria-hidden="true" /> Reset Saved Grades
        </button>}
      </footer>
    </div>
  </main>;
}
