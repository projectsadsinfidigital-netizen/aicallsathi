import { describe, expect, it } from 'vitest';
import { processSystemJob } from '../src/jobs.js';

describe('system jobs', () => {
  it('answers ping', async () => {
    const result = await processSystemJob({ name: 'system.ping', data: { requestedAt: new Date().toISOString() } });
    expect(result.ok).toBe(true);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('rejects unknown jobs', async () => {
    await expect(processSystemJob({ name: 'nope' as never, data: { requestedAt: '' } })).rejects.toThrow('Unknown system job');
  });
});
