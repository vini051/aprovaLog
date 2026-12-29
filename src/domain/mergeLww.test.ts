import { describe, expect, it } from 'vitest';
import {
  mergeAppSettingsLww,
  mergeCollectionsLww,
  resolveEntityLww,
  stripLocalFields,
} from './mergeLww';
import type { AppSettings, Subject } from '../types/domain';

function makeSubject(overrides: Partial<Subject> = {}): Subject {
  return {
    id: 'subj-1',
    name: 'Direito Constitucional',
    short_name: 'DCON',
    color_hex: '#10b981',
    is_archived: false,
    updated_at: '2026-05-01T10:00:00.000Z',
    deleted_at: null,
    is_dirty: false,
    ...overrides,
  };
}

describe('LWW Merge Engine', () => {
  it('resolves timestamp conflicts keeping the newer updated_at record', () => {
    const localOlder = makeSubject({
      name: 'Nome Antigo Local',
      updated_at: '2026-05-01T10:00:00.000Z',
      is_dirty: true,
    });
    const remoteNewer = stripLocalFields(
      makeSubject({
        name: 'Nome Novo Remoto',
        updated_at: '2026-05-01T12:30:00.000Z',
      }),
    );

    const res1 = resolveEntityLww(localOlder, remoteNewer);
    expect(res1.source).toBe('remote');
    expect(res1.winner.name).toBe('Nome Novo Remoto');

    const localNewer = makeSubject({
      name: 'Nome Mais Recente Local',
      updated_at: '2026-05-02T08:00:00.000Z',
      is_dirty: true,
    });

    const res2 = resolveEntityLww(localNewer, remoteNewer);
    expect(res2.source).toBe('local');
    expect(res2.winner.name).toBe('Nome Mais Recente Local');
    expect('is_dirty' in res2.winner).toBe(false);
  });

  it('propagates tombstones (deleted_at !== null) across devices and keeps them in merged JSON', () => {
    const localLive = makeSubject({
      id: 'subj-deleted',
      updated_at: '2026-05-01T10:00:00.000Z',
      deleted_at: null,
    });
    const remoteTombstone = stripLocalFields(
      makeSubject({
        id: 'subj-deleted',
        updated_at: '2026-05-01T11:00:00.000Z',
        deleted_at: '2026-05-01T11:00:00.000Z',
      }),
    );

    const result = mergeCollectionsLww([localLive], [remoteTombstone]);
    expect(result.merged).toHaveLength(1);
    expect(result.merged[0].deleted_at).toBe('2026-05-01T11:00:00.000Z');
    expect(result.remoteChangedCount).toBe(1);
    expect(result.needsPush).toBe(false);
  });

  it('prefers tombstone deterministically when timestamps are identical', () => {
    const sameTs = '2026-05-05T15:00:00.000Z';
    const localLive = makeSubject({ updated_at: sameTs, deleted_at: null });
    const remoteDeleted = stripLocalFields(
      makeSubject({ updated_at: sameTs, deleted_at: sameTs }),
    );

    const { winner } = resolveEntityLww(localLive, remoteDeleted);
    expect(winner.deleted_at).toBe(sameTs);
  });

  it('merges disjoint local and remote entities, strips is_dirty, and flags needsPush', () => {
    const localOnly = makeSubject({
      id: 'b-local',
      name: 'Direito Penal',
      updated_at: '2026-05-03T10:00:00.000Z',
      is_dirty: true,
    });
    const remoteOnly = stripLocalFields(
      makeSubject({
        id: 'a-remote',
        name: 'Contabilidade',
        updated_at: '2026-05-02T10:00:00.000Z',
      }),
    );

    const merged = mergeCollectionsLww([localOnly], [remoteOnly]);
    expect(merged.merged.map((m) => m.id)).toEqual(['a-remote', 'b-local']);
    expect(merged.needsPush).toBe(true);
    expect(merged.remoteChangedCount).toBe(1);
    for (const item of merged.merged) {
      expect('is_dirty' in item).toBe(false);
    }
  });

  it('merges singleton app_settings by updated_at', () => {
    const localSettings: AppSettings = {
      id: 'global',
      weekly_hours_goal_minutes: 840,
      pomodoro_work_minutes: 50,
      pomodoro_break_minutes: 10,
      default_scoring_view: 'gross',
      updated_at: '1970-01-01T00:00:00.000Z',
      is_dirty: false,
    };
    const remoteSettings = {
      id: 'global' as const,
      weekly_hours_goal_minutes: 1200,
      pomodoro_work_minutes: 45,
      pomodoro_break_minutes: 15,
      default_scoring_view: 'net' as const,
      updated_at: '2026-05-04T09:00:00.000Z',
    };

    const res = mergeAppSettingsLww(localSettings, remoteSettings);
    expect(res.winner.weekly_hours_goal_minutes).toBe(1200);
    expect(res.winner.default_scoring_view).toBe('net');
    expect(res.changedLocally).toBe(true);
    expect(res.needsPush).toBe(false);
  });
});
