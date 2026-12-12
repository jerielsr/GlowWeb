export type FixtureKind = 'dmx-rgb' | 'dmx-rgbw' | 'dimmer' | 'wled' | 'phone';
export type CueKind = 'scene' | 'hit';

export interface Fixture {
  id: string;
  name: string;
  kind: FixtureKind;
  address?: number;
  universe?: number;
  ip?: string;
  segment?: number;
  joinCode?: string;
  online?: boolean;
}

export interface FixtureLook {
  intensity: number;
  color: string;
}

export type Look = Record<string, FixtureLook>;

export interface HitStep {
  id: string;
  name: string;
  look: Look;
  fadeMs: number;
  holdMs: number;
}

export interface Cue {
  id: string;
  name: string;
  kind: CueKind;
  color: string;
  fadeMs: number;
  snapshot: Look;
  steps: HitStep[];
  updatedAt?: number;
}

export interface GlowState {
  fixtures: Fixture[];
  cues: Cue[];
  look: Look;
  triggerToken: string;
  globalFadeMs: number;
  networks?: string[];
  tunnel?: { running: boolean; url: string };
}

export type ServerMessage =
  | { type: 'state'; state: GlowState }
  | { type: 'look'; look: Look }
  | { type: 'cue:started'; cueId: string; cueName: string }
  | { type: 'phone:status'; joinCode: string; online: boolean }
  | { type: 'fixture:status'; fixtureId: string; online: boolean }
  | { type: 'tunnel'; running: boolean; url: string }
  | { type: 'phone:joined'; fixtureName: string }
  | { type: 'phone:look'; look: FixtureLook }
  | { type: 'phone:error'; message: string };
