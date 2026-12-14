export interface Settings {
  hints: boolean;
  tolerance: 1 | 3 | 5;
  time: 'morning' | 'noon' | 'evening' | 'night' | 'cycle';
  weather: 'clear' | 'rain' | 'fog';
  traffic: 'low' | 'medium' | 'high';
  graphics: 'low' | 'medium' | 'high';
  voice: boolean;
  sound: boolean;
  showFps: boolean;
}

export interface Record {
  points: number;
  tickets: { t: number; title: string; code: string; points: number; detail: string }[];
  tests: { t: number; passed: boolean; minors: number; critical: string | null }[];
  suspensions: number;
  miles: number;
}

const DEF: Settings = { hints: true, tolerance: 1, time: 'noon', weather: 'clear', traffic: 'medium', graphics: 'medium', voice: true, sound: true, showFps: false };
const REC: Record = { points: 0, tickets: [], tests: [], suspensions: 0, miles: 0 };

function load<T>(key: string, def: T): T {
  try {
    const s = localStorage.getItem(key);
    if (s) return { ...def, ...JSON.parse(s) };
  } catch { /* ignore */ }
  return JSON.parse(JSON.stringify(def));
}

export const store = {
  settings: load<Settings>('lp.settings', DEF),
  record: load<Record>('lp.record', REC),
  saveSettings() { try { localStorage.setItem('lp.settings', JSON.stringify(this.settings)); } catch { /* ignore */ } },
  saveRecord() { try { localStorage.setItem('lp.record', JSON.stringify(this.record)); } catch { /* ignore */ } },
};

export const TIME_HOURS: Record2 = { morning: 8, noon: 12.5, evening: 18.6, night: 22, cycle: 17 };
type Record2 = { [k in Settings['time']]: number };
