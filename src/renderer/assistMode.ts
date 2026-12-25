const ASSIST_KEY = 'hullbeat.assist';

export function loadAssistMode(): boolean {
  try {
    return window.localStorage.getItem(ASSIST_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveAssistMode(enabled: boolean): void {
  try {
    window.localStorage.setItem(ASSIST_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage failures
  }
}
