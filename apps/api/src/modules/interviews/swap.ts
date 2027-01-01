import type { Interview, SwapInterviewsInput } from '@drivegrid/shared';
import { driveTransaction } from '../../db/pool.ts';
import { ConflictError, NotFoundError } from '../../http/errors.ts';
import type { SessionUser } from '../auth/sessions.ts';
import { appendInterviewEvent } from '../events/eventStore.ts';
import { assertVersion, driveOfInterviews, auditChange, lockInterviews, MOVABLE, saveInterview } from './mutation.ts';
import { assertPlacement } from './placement.ts';
import { withClashDiagnostics } from './repository.ts';

/** `target` as it will be once it takes the swapped fields from `source`. */
function exchange(target: Interview, source: Interview, mode: SwapInterviewsInput['swapMode']): Interview {
  return {
    ...target,
    slot: mode === 'time' || mode === 'all' ? source.slot : target.slot,
    roomId: mode === 'room' || mode === 'all' ? source.roomId : target.roomId,
    panelId: mode === 'panel' || mode === 'all' ? source.panelId : target.panelId,
  };
}

export async function swapInterviews(user: SessionUser, input: SwapInterviewsInput): Promise<Interview[]> {
  const aId = input.interviewAId.toLowerCase();
  const bId = input.interviewBId.toLowerCase();
  const driveId = await driveOfInterviews(user, [aId, bId]);

  return driveTransaction(driveId, async (client) => {
    const locked = await lockInterviews(client, driveId, [aId, bId]);
    const a = locked.find((row) => row.id === aId);
    const b = locked.find((row) => row.id === bId);
    if (!a || !b) throw new NotFoundError('No such interview.');
    assertVersion(a, input.versionA);
    assertVersion(b, input.versionB);
    for (const row of [a, b]) {
      if (!MOVABLE.includes(row.status)) throw new ConflictError(`A ${row.status} interview cannot be moved.`);
    }

    const pairs = [
      { before: a, next: exchange(a, b, input.swapMode) },
      { before: b, next: exchange(b, a, input.swapMode) },
    ];
    for (const { next } of pairs) await assertPlacement(client, { ...next, ...next.slot });

    // The first update overlaps the second interview until that one moves too, so check later.
    await client.query('SET CONSTRAINTS excl_student_clash, excl_panel_clash, excl_room_clash DEFERRED');
    const saved = await withClashDiagnostics(
      client,
      pairs.map(({ next }) => ({ ...next, ...next.slot, interviewId: next.id })),
      async () => {
        const rows: Interview[] = [];
        for (const { next } of pairs) rows.push(await saveInterview(client, next));
        // Check now instead of at COMMIT: same atomic result, but we can still name what clashed.
        await client.query('SET CONSTRAINTS excl_student_clash, excl_panel_clash, excl_room_clash IMMEDIATE');
        return rows;
      },
    );

    for (const [index, { before }] of pairs.entries()) {
      await auditChange(client, user.id, 'interview.swapped', before, saved[index]!);
    }
    const changes = pairs.map(({ before }, index) => ({ before, after: saved[index]! }));
    await appendInterviewEvent(client, user.id, 'INTERVIEWS_SWAPPED', changes);
    return saved;
  });
}
