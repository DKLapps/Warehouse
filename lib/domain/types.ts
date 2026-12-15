import type { PromoAdvice } from './advice';
import type { RevenueCatProjects } from './metrics';
// Shared domain types. Everything in lib/domain is pure: no network, no database, no clock
// other than the `now` passed in.

export type Checks = 'none' | 'pending' | 'success' | 'failure';

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  branch: string;
  headSha: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  /** null: GitHub has not computed it yet. */
  mergeable: boolean | null;
  checks: Checks;
  openedAt: Date;
  updatedAt: Date;
  sessionId: string | null;
}

export interface Repo {
  fullName: string;
  projectId: string;
  defaultBranch: string;
}

export interface Project {
  id: string;
  name: string;
}

export interface Settings {
  /** 'HH:MM' in `timezone`. The window may cross midnight. */
  quietStart: string;
  quietEnd: string;
  timezone: string;
  telegramChatId: string | null;
  lastDigestAt: Date | null;
  /** When the weekly report last went out (Fridays). */
  lastWeeklyAt: Date | null;
  /** One-time code that binds the owner's Telegram chat. */
  telegramLinkCode: { code: string; expiresAt: Date } | null;
  /** Set by sign-out: sessions issued before this moment are no longer accepted. */
  sessionsValidAfter: Date | null;
  /** A trial dearer than this over the last 7 days is a note (in the ad spend's currency). */
  metricsTrialCostLimit: number;
  /** The morning digest carries yesterday's numbers, and goes out for them alone. */
  metricsInDigest: boolean;
  /** RevenueCat projects the keys see, and the Warehouse project chosen for each. */
  revenuecatProjects: RevenueCatProjects;
  /** Claude's latest promotion tips (Fridays); a try in progress has no products. */
  promoAdvice: PromoAdvice | null;
}

export const DEFAULT_SETTINGS: Settings = {
  quietStart: '23:00',
  quietEnd: '08:00',
  timezone: 'Asia/Almaty',
  telegramChatId: null,
  lastDigestAt: null,
  lastWeeklyAt: null,
  telegramLinkCode: null,
  sessionsValidAfter: null,
  metricsTrialCostLimit: 15,
  metricsInDigest: true,
  revenuecatProjects: {},
  promoAdvice: null,
};

export interface Snapshot {
  projects: Project[];
  repos: Repo[];
  prs: PullRequest[];
}
