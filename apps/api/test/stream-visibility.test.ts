import { describe, expect, it } from 'vitest';
import { visiblePayload, type Viewer } from '../src/modules/events/visibility.ts';

const entry = (n: 'a' | 'b') => ({
  id: `interview-${n}`,
  companyId: `company-${n}`,
  studentId: `student-${n}`,
  panelId: `panel-${n}`,
  previousPanelId: `old-panel-${n}`,
});
const swap = { payload: { interviews: [entry('a'), entry('b')] }, targetStudentIds: ['student-a', 'student-b'] };

const viewer = (role: Viewer['role'], over: Partial<Viewer> = {}): Viewer => ({
  role,
  userId: 'nobody',
  companyIds: new Set(),
  panelIds: new Set(),
  ...over,
});

describe('stream visibility', () => {
  it('gives an admin everything', () => {
    expect(visiblePayload(viewer('admin'), swap)).toEqual(swap.payload);
  });

  it.each([
    ['student', viewer('student', { userId: 'student-a' })],
    ['company', viewer('company', { companyIds: new Set(['company-a']) })],
    ['panelist', viewer('panelist', { panelIds: new Set(['panel-a']) })],
    ['previous panelist', viewer('panelist', { panelIds: new Set(['old-panel-a']) })],
  ])('trims a swap to what a %s owns', (_name, who) => {
    expect(visiblePayload(who, swap)).toEqual({ interviews: [entry('a')] });
  });

  it('hides other people’s events completely', () => {
    for (const role of ['student', 'company', 'panelist'] as const) {
      expect(visiblePayload(viewer(role), swap)).toBeNull();
    }
  });

  it('hides non-interview events from students and panelists', () => {
    const invite = { payload: { companyId: 'company-a', role: 'panelist' }, targetStudentIds: [] };
    expect(visiblePayload(viewer('student'), invite)).toBeNull();
    expect(visiblePayload(viewer('panelist'), invite)).toBeNull();
    expect(visiblePayload(viewer('company', { companyIds: new Set(['company-a']) }), invite)).toEqual(invite.payload);
  });
});
