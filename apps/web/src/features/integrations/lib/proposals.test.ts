import { describe, expect, it } from 'vitest';
import { canDecide, effectiveStatus, formatCountdown, hasDeadline, PROPOSAL_STATUS, PROPOSAL_WARNING, proposalWarnings, remainingMs } from './proposals';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const inMinutes = (m: number) => new Date(NOW + m * 60_000).toISOString();

describe('effectiveStatus / canDecide', () => {
  it('keeps the server status while the deadline is in the future', () => {
    expect(effectiveStatus({ status: 'pending', expiresAt: inMinutes(5) }, NOW)).toBe('pending');
    expect(canDecide({ status: 'pending', expiresAt: inMinutes(5) }, NOW)).toBe(true);
  });

  it('shows a pending or approved proposal as expired once its deadline passed', () => {
    expect(effectiveStatus({ status: 'pending', expiresAt: inMinutes(-1) }, NOW)).toBe('expired');
    expect(effectiveStatus({ status: 'approved', expiresAt: inMinutes(0) }, NOW)).toBe('expired');
    expect(canDecide({ status: 'pending', expiresAt: inMinutes(-1) }, NOW)).toBe(false);
  });

  it('does not rewrite terminal statuses', () => {
    for (const status of ['rejected', 'applied', 'conflict', 'interrupted', 'applying'] as const) {
      expect(effectiveStatus({ status, expiresAt: inMinutes(-60) }, NOW)).toBe(status);
      expect(canDecide({ status, expiresAt: inMinutes(60) }, NOW)).toBe(false);
    }
  });

  it('only pending and approved show a countdown', () => {
    expect(hasDeadline(PROPOSAL_STATUS.PENDING)).toBe(true);
    expect(hasDeadline(PROPOSAL_STATUS.APPROVED)).toBe(true);
    expect(hasDeadline(PROPOSAL_STATUS.APPLIED)).toBe(false);
  });
});

describe('countdown', () => {
  it('formats m:ss and h:mm:ss and never goes negative', () => {
    expect(formatCountdown(14 * 60_000 + 5_000)).toBe('14:05');
    expect(formatCountdown(61 * 60_000)).toBe('1:01:00');
    expect(formatCountdown(-5)).toBe('0:00');
    expect(remainingMs(inMinutes(-3), NOW)).toBe(0);
    expect(remainingMs('nonsense', NOW)).toBe(0);
  });
});

describe('proposalWarnings', () => {
  const base = 'a'.repeat(64);
  const other = 'b'.repeat(64);

  it('is empty when nothing differs', () => {
    expect(proposalWarnings({ proposalBaseHash: base, buffer: { dirty: false, baseHash: base }, diskHash: base })).toEqual([]);
    expect(proposalWarnings({ proposalBaseHash: base, buffer: null, diskHash: null })).toEqual([]);
  });

  it('flags a dirty buffer', () => {
    expect(proposalWarnings({ proposalBaseHash: base, buffer: { dirty: true, baseHash: base }, diskHash: base })).toEqual([PROPOSAL_WARNING.DIRTY]);
  });

  it('flags a buffer based on a different disk version', () => {
    expect(proposalWarnings({ proposalBaseHash: base, buffer: { dirty: false, baseHash: other }, diskHash: null })).toEqual([PROPOSAL_WARNING.BUFFER_BASE_DIFFERS]);
  });

  it('flags a file on disk that moved on since the proposal', () => {
    expect(proposalWarnings({ proposalBaseHash: base, buffer: null, diskHash: other })).toEqual([PROPOSAL_WARNING.DISK_DIFFERS]);
  });

  it('reports every applicable reason', () => {
    expect(proposalWarnings({ proposalBaseHash: base, buffer: { dirty: true, baseHash: other }, diskHash: other })).toEqual([
      PROPOSAL_WARNING.DIRTY,
      PROPOSAL_WARNING.BUFFER_BASE_DIFFERS,
      PROPOSAL_WARNING.DISK_DIFFERS,
    ]);
  });
});
