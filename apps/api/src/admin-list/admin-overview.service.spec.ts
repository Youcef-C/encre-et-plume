import { AdminOverviewService } from './admin-overview.service';

const make = (role: 'admin' | 'maintainer') => {
  const prisma: any = { account: { findUnique: jest.fn().mockResolvedValue({ role }) }, article: { count: jest.fn().mockResolvedValue(2) } };
  const queue: any = { getCounts: jest.fn().mockResolvedValue({ failed: 1 }) };
  const reports: any = { counts: jest.fn().mockResolvedValue({ a_traiter: 4, en_cours: 1, resolu: 9 }) };
  const support: any = { activeCount: jest.fn().mockResolvedValue(3) };
  const sanctions: any = { pendingAppealCount: jest.fn().mockResolvedValue(5) };
  const contests: any = { adminCounts: jest.fn().mockResolvedValue({ pending: 6 }) };
  const editors: any = { counts: jest.fn().mockResolvedValue({ pending: 7 }) };
  const finance: any = { counts: jest.fn().mockResolvedValue({ refundRequests: 8, disputes: 9 }) };
  return { svc: new AdminOverviewService(prisma, queue, reports, support, sanctions, contests, editors, finance), queue, sanctions, editors, finance };
};

describe('AdminOverviewService', () => {
  it('counts every queue for an admin', async () => {
    const { svc, queue } = make('admin');
    const o = await svc.overview('a1');
    expect(o).toMatchObject({ reportsToHandle: 4, ticketsOpen: 3, appealsPending: 5, contestsPending: 6, articlesPending: 2, editorsPending: 7, refundRequests: 8, disputes: 9 });
    expect(o.failedJobs).toBe(queue.getCounts.mock.calls.length);
  });

  it('withholds the admin-only counts from a maintainer and scopes appeals to them', async () => {
    const { svc, queue, sanctions, editors, finance } = make('maintainer');
    const o = await svc.overview('m1');
    expect(o).toMatchObject({ reportsToHandle: 4, appealsPending: 5, editorsPending: null, failedJobs: null, refundRequests: null, disputes: null });
    expect(sanctions.pendingAppealCount).toHaveBeenCalledWith('m1');
    expect(editors.counts).not.toHaveBeenCalled();
    expect(finance.counts).not.toHaveBeenCalled();
    expect(queue.getCounts).not.toHaveBeenCalled();
  });
});
