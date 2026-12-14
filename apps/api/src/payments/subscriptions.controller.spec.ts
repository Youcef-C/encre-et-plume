import { ConflictException } from '@nestjs/common';
import { SubscriptionsController } from './subscriptions.controller';
import type { AuthRequest } from '../auth/guards/session.guard';

// MR-4 x AD-10: the supporter's own cancel, tier change and resume land in their action log, on the supported scope.
describe('SubscriptionsController (action log)', () => {
  const item = (scope: 'project' | 'profile') => ({ id: 's1', scope, scopeId: 'x1', tier: { id: 't1', name: 'Mécène', priceCents: 500 }, nextTier: null });
  const make = () => {
    const svc = { cancel: jest.fn(), changeTier: jest.fn(), resume: jest.fn() };
    const actionLog = { record: jest.fn().mockResolvedValue(undefined) };
    return { svc, actionLog, ctl: new SubscriptionsController(svc as never, actionLog as never) };
  };
  const req = { accountId: 'me', identityDegraded: false } as AuthRequest;

  it('a cancel on a project subscription (scopeId = the work) is logged on the work', async () => {
    const { svc, actionLog, ctl } = make();
    svc.cancel.mockResolvedValue(item('project'));
    await ctl.cancel('s1', req);
    expect(actionLog.record).toHaveBeenCalledWith({ actorId: 'me', action: 'subscription_cancel', targetType: 'work', targetId: 'x1' });
  });

  it('a tier change and a resume on a profile subscription are logged on the account', async () => {
    const { svc, actionLog, ctl } = make();
    svc.changeTier.mockResolvedValue({ subscription: item('profile'), confirmUrl: null });
    await ctl.changeTier('s1', { tierId: 't2', prorationDate: 1 } as never, req);
    svc.resume.mockResolvedValue(item('profile'));
    await ctl.resume('s1', req);
    expect(actionLog.record.mock.calls.map((c) => c[0])).toEqual([
      { actorId: 'me', action: 'subscription_change', targetType: 'account', targetId: 'x1' },
      { actorId: 'me', action: 'subscription_resume', targetType: 'account', targetId: 'x1' },
    ]);
  });

  it('a refused change logs nothing', async () => {
    const { svc, actionLog, ctl } = make();
    svc.cancel.mockRejectedValue(new ConflictException());
    await expect(ctl.cancel('s1', req)).rejects.toThrow(ConflictException);
    expect(actionLog.record).not.toHaveBeenCalled();
  });
});
