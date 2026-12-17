import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MembersService, canManageProject, groupDeciders, hasGroupPermission, isGroupLeader, proposalOutcome, reducedBy } from './members.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { requestContext } from '../observability/request-context';

/**
 * CS-10 group members / permissions / revenue split. Mocked Prisma (same idiom as PagesService's
 * spec): the rules under test are pure service logic on top of the WorkCreator rows.
 */

const CREATOR = (o: Record<string, unknown> = {}) => ({
  id: 'wc-owner',
  workId: 'work-1',
  accountId: 'acc-me',
  role: 'scenariste',
  order: 0,
  groupRole: 'leader',
  permissions: ['ecriture', 'corrections'],
  sharePct: 100,
  account: { id: 'acc-me', displayName: 'Moi', avatar: null, profileSlug: 'moi' },
  ...o,
});

const YUKI = (o: Record<string, unknown> = {}) =>
  CREATOR({
    id: 'wc-yuki',
    accountId: 'acc-yuki',
    role: 'dessinateur',
    order: 1,
    groupRole: 'member',
    permissions: ['ecriture', 'corrections'],
    sharePct: 0,
    account: { id: 'acc-yuki', displayName: 'Yuki Moreau', avatar: null, profileSlug: 'yuki' },
    ...o,
  });

const PROJECT = (creators: unknown[] = [CREATOR(), YUKI()], o: Record<string, unknown> = {}) => ({
  id: 'proj-1',
  slug: 'lames-de-brume',
  title: 'Lames de brume',
  ownerId: 'acc-me',
  visibility: 'prive',
  workId: 'work-1',
  work: { id: 'work-1', creators },
  invitations: [],
  ...o,
});

describe('MembersService', () => {
  let service: MembersService;
  let prisma: any;
  let notifications: { create: jest.Mock };

  // The group the in-transaction re-reads (`workCreator.findFirst`) resolve against.
  let current = PROJECT() as { work: { creators: { id: string; accountId: string }[] } };
  const setProject = (p: unknown) => {
    current = p as typeof current;
    prisma.project.findUnique.mockResolvedValue(p);
    prisma.project.findFirst.mockResolvedValue(p);
  };

  const build = () => {
    current = PROJECT() as typeof current;
    prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue(PROJECT()),
        findFirst: jest.fn().mockResolvedValue(PROJECT()),
      },
      account: {
        findUnique: jest.fn().mockResolvedValue({ profile: { creatorRoles: ['scenariste'] } }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      // CS-10: pending proposals (« Modification en attente ») and their consents.
      groupProposal: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 'prop-1', ...data })),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        count: jest.fn().mockResolvedValue(0),
      },
      groupProposalConsent: { create: jest.fn().mockResolvedValue({}) },
      // Studio 5B « Activité du groupe » — the project's invitation events.
      invitation: { findMany: jest.fn().mockResolvedValue([]) },
      workCreator: {
        create: jest.fn().mockResolvedValue({}),
        findFirst: jest.fn().mockImplementation(({ where }: { where: { id?: string; accountId?: string } }) =>
          Promise.resolve(current.work.creators.find((c) => (!where.id || c.id === where.id) && (!where.accountId || c.accountId === where.accountId)) ?? null),
        ),
        count: jest.fn().mockResolvedValue(0),
        findUnique: jest.fn().mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'member', sharePct: 0 }),
        // (A revoke re-reads the owner's LIVE credit under its locks (MR-7 fix round 1): the findFirst above resolves it.)
        // N3: the revenue-split save re-reads the member set INSIDE its transaction.
        findMany: jest.fn().mockResolvedValue([{ id: 'wc-owner' }, { id: 'wc-yuki' }]),
        update: jest.fn().mockResolvedValue({}),
        // Revoke RETIRES the row (never deletes it) — guarded on `retiredAt: null` so a concurrent
        // second revoke matches nothing instead of transferring the share twice.
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        delete: jest.fn().mockResolvedValue({}),
      },
      // The append-only group history, written in the same transaction as each change.
      groupEvent: {
        create: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      // MR-1: every split write versions the split (before + after) in its own transaction.
      revenueSplit: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }: { data: { version: number } }) => Promise.resolve({ id: `split-v${data.version}`, ...data })),
      },
      // R2-1c: revoke evicts the member from the project's Discussion thread in the same transaction.
      conversation: { findUnique: jest.fn().mockResolvedValue({ id: 'conv-1' }) },
      conversationParticipant: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      // CS-11: a departure re-syncs the rights (Work row lock, then the rights state): no agreement by default.
      $queryRaw: jest.fn().mockResolvedValue([{ rightsOptOuts: [] }]),
      rightsAgreement: { findMany: jest.fn().mockResolvedValue([]) },
      rightsConsent: { findMany: jest.fn().mockResolvedValue([]) },
      work: { update: jest.fn() },
      chapter: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $transaction: jest.fn((arg: unknown) =>
        typeof arg === 'function' ? (arg as (tx: unknown) => Promise<unknown>)(prisma) : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    notifications = { create: jest.fn().mockResolvedValue(null) };
    // Q14: the permission-change limiter, always under the limit here (its own block below drives it).
    service = new MembersService(prisma as unknown as PrismaService, notifications as unknown as NotificationsService, {
      incrOrThrow: jest.fn().mockResolvedValue(1),
      expire: jest.fn(),
    } as never);
  };

  beforeEach(build);

  // ── GET /projects/:slug/members ────────────────────────────────────────────
  describe('getMembers', () => {
    it('returns the owner first then order asc, with effective permissions and the split total', async () => {
      const res = await service.getMembers('acc-me', 'lames-de-brume');
      expect(res.members.map((m) => m.id)).toEqual(['wc-owner', 'wc-yuki']);
      expect(res.members[0]).toMatchObject({
        accountId: 'acc-me',
        name: 'Moi',
        slug: 'moi',
        isOwner: true,
        groupRole: 'leader',
        sharePct: 100,
      });
      // leadership implies every permission, without touching the stored toggles
      expect(res.members[0].permissions).toEqual(['ecriture', 'corrections']);
      expect(res.members[0].effectivePermissions).toEqual(['ecriture', 'corrections', 'fusion']);
      expect(res.members[1].effectivePermissions).toEqual(['ecriture', 'corrections']);
      expect(res.splitTotal).toBe(100);
      expect(res.projectId).toBe('proj-1');
    });

    // The owner is a member BY DEFINITION (`isMemberOf` says so), but the group page reads
    // WorkCreator rows — a project whose owner has none rendered an empty Membres table AND an
    // empty « Partage des revenus ». Repair on read so the two can never disagree again.
    describe('a project whose owner has no membership row', () => {
      const repaired = (o: Record<string, unknown> = {}) =>
        CREATOR({ id: 'wc-new', groupRole: 'leader', sharePct: 100, ...o });

      it('adds the owner as the order-0 leader holding the whole split when alone', async () => {
        setProject(PROJECT([]));
        prisma.workCreator.create.mockImplementation(async () => {
          setProject(PROJECT([repaired()])); // the reload sees the repaired group
          return {};
        });

        const res = await service.getMembers('acc-me', 'lames-de-brume');
        expect(prisma.workCreator.create).toHaveBeenCalledWith({
          data: { workId: 'work-1', accountId: 'acc-me', role: 'scenariste', order: 0, groupRole: 'leader', sharePct: 100 },
        });
        expect(res.members).toHaveLength(1);
        expect(res.members[0]).toMatchObject({ accountId: 'acc-me', isOwner: true, groupRole: 'leader', sharePct: 100 });
        expect(res.splitTotal).toBe(100);
        expect(res.viewer).toMatchObject({ memberId: 'wc-new', canManage: true, isLeader: true });
      });

      it('gives the owner only what the other members left, never breaking the 100 % invariant', async () => {
        setProject(PROJECT([YUKI({ sharePct: 40 })]));
        prisma.workCreator.create.mockResolvedValue({});
        await service.getMembers('acc-me', 'lames-de-brume');
        expect(prisma.workCreator.create.mock.calls[0][0].data.sharePct).toBe(60);
      });

      it('takes the owner craft from their profile', async () => {
        setProject(PROJECT([]));
        prisma.account.findUnique.mockResolvedValue({ profile: { creatorRoles: ['dessinateur'] } });
        prisma.workCreator.create.mockResolvedValue({});
        await service.getMembers('acc-me', 'lames-de-brume');
        expect(prisma.workCreator.create.mock.calls[0][0].data.role).toBe('dessinateur');
      });

      it('leaves a group that already holds its owner alone', async () => {
        await service.getMembers('acc-me', 'lames-de-brume');
        expect(prisma.workCreator.create).not.toHaveBeenCalled();
      });

      // A non-owner viewer must not trigger a write they cannot see the point of — but they must
      // still get a correct list, so the repair runs for them too. It is idempotent either way.
      it('Task 25: never repairs while an admin views the site as a member (the read stays a read)', async () => {
        setProject(PROJECT([YUKI()]));
        await requestContext.run({ requestId: 'r', viewAs: { adminId: 'admin-1', targetId: 'acc-yuki' } }, () => service.getMembers('acc-yuki', 'lames-de-brume'));
        expect(prisma.workCreator.create).not.toHaveBeenCalled();
      });

      it('still repairs when a plain member is the one reading', async () => {
        setProject(PROJECT([YUKI()]));
        prisma.workCreator.create.mockResolvedValue({});
        await service.getMembers('acc-yuki', 'lames-de-brume');
        expect(prisma.workCreator.create).toHaveBeenCalled();
      });
    });

    // « A membership change affects the FUTURE »: a removed / departed member keeps their credit on
    // the work but is no longer in the group — the group page (and every gate) loads current rows only.
    it('loads CURRENT members only — a retired row is not in the group', async () => {
      await service.getMembers('acc-me', 'lames-de-brume');
      const include = prisma.project.findUnique.mock.calls[0][0].include;
      expect(include.work.include.creators.where).toEqual({ retiredAt: null });
    });

    it('exposes viewer flags: a leader can manage, a plain member cannot', async () => {
      const asLeader = await service.getMembers('acc-me', 'lames-de-brume');
      expect(asLeader.viewer).toEqual({ memberId: 'wc-owner', groupRole: 'leader', canManage: true, isLeader: true });
      const asMember = await service.getMembers('acc-yuki', 'lames-de-brume');
      expect(asMember.viewer).toEqual({ memberId: 'wc-yuki', groupRole: 'member', canManage: false, isLeader: false });
    });

    it('a co-leader can manage but is not a leader', async () => {
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' })]));
      const res = await service.getMembers('acc-yuki', 'lames-de-brume');
      expect(res.viewer).toEqual({ memberId: 'wc-yuki', groupRole: 'coleader', canManage: true, isLeader: false });
    });

    it('lists pending project invitations as display-only rows', async () => {
      setProject(
        PROJECT([CREATOR()], {
          invitations: [
            {
              id: 'inv-1',
              createdAt: new Date('2026-12-11T09:00:00.000Z'),
              toUser: { displayName: 'Léa Bonnet', avatar: null, profileSlug: 'lea', profile: { creatorRoles: ['dessinateur'] } },
            },
          ],
        }),
      );
      const res = await service.getMembers('acc-me', 'lames-de-brume');
      // Studio 5B: the craft they would join with (the accept path's rule) and when they were invited.
      expect(res.pending).toEqual([
        {
          invitationId: 'inv-1',
          name: 'Léa Bonnet',
          avatar: null,
          slug: 'lea',
          creatorRole: 'dessinateur',
          invitedAt: '2026-12-11T09:00:00.000Z',
        },
      ]);
    });

    // Studio 5B « Activité du groupe » — invitations are the only group events with a timestamp:
    // sent (« X a invité Y »), accepted (« Y a rejoint le projet »), declined.
    it('derives the group activity from the project invitations, newest first and capped', async () => {
      prisma.invitation.findMany.mockResolvedValue([
        {
          status: 'accepted',
          createdAt: new Date('2026-12-01T10:00:00.000Z'),
          respondedAt: new Date('2026-12-02T10:00:00.000Z'),
          fromUser: { displayName: 'Moi' },
          toUser: { displayName: 'Yuki Moreau', profile: { creatorRoles: ['dessinateur'] } },
        },
        {
          status: 'pending',
          createdAt: new Date('2026-12-03T10:00:00.000Z'),
          respondedAt: null,
          fromUser: { displayName: 'Moi' },
          toUser: { displayName: 'Léa Bonnet', profile: null },
        },
      ]);
      const res = await service.getMembers('acc-me', 'lames-de-brume');
      expect(prisma.invitation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { projectId: 'proj-1' }, orderBy: { createdAt: 'desc' }, take: 20 }),
      );
      expect(res.activity).toEqual([
        { kind: 'invited', at: '2026-12-03T10:00:00.000Z', actorName: 'Moi', targetName: 'Léa Bonnet', creatorRole: 'scenariste' },
        { kind: 'joined', at: '2026-12-02T10:00:00.000Z', actorName: 'Yuki Moreau', targetName: null, creatorRole: 'dessinateur' },
        { kind: 'invited', at: '2026-12-01T10:00:00.000Z', actorName: 'Moi', targetName: 'Yuki Moreau', creatorRole: 'dessinateur' },
      ]);
    });

    // …merged with the append-only group history: removals, departures, role / leadership / share.
    it('CS-11: a terms change reads before → after (ownership, sole owner, clauses granted or withdrawn, précisions)', async () => {
      prisma.invitation.findMany.mockResolvedValue([]);
      const ALL = { publication: true, promotion: true, concours: true, espace_editeurs: true };
      prisma.groupEvent.findMany.mockResolvedValue([
        {
          kind: 'rights_changed', createdAt: new Date('2026-12-09T10:00:00.000Z'), actorId: 'acc-me', subjectId: null, actor: { displayName: 'Moi' }, subject: null,
          before: { version: 1, ownershipModel: 'equal', soleOwnerId: null, clauses: ALL },
          after: { version: 2, ownershipModel: 'sole', soleOwnerId: 'acc-me', clauses: { ...ALL, concours: false, promotion: true }, notesChanged: true },
        },
      ]);
      const [item] = (await service.getMembers('acc-me', 'lames-de-brume')).activity;
      expect(item!.rightsChange).toEqual({ ownership: { from: 'equal', to: 'sole' }, granted: [], withdrawn: ['concours'], notesChanged: true });
    });

    it('PUB-1: an unpublished chapter shows in the group activity, as the actor\'s own move', async () => {
      prisma.invitation.findMany.mockResolvedValue([]);
      prisma.groupEvent.findMany.mockResolvedValue([
        { kind: 'chapter_unpublished', createdAt: new Date('2026-12-15T10:00:00.000Z'), actorId: 'acc-me', subjectId: null, actor: { displayName: 'Moi' }, subject: null, before: null, after: { chapterNumber: 3, title: 'La marée' } },
      ]);
      const [item] = (await service.getMembers('acc-me', 'lames-de-brume')).activity;
      expect(item).toEqual({ kind: 'chapter_unpublished', at: '2026-12-15T10:00:00.000Z', actorName: 'Moi', targetName: null, creatorRole: null, chapterNumber: 3 });
    });

    it('CS-11: the rights history reaches the whole group with its version', async () => {
      prisma.invitation.findMany.mockResolvedValue([]);
      const ev = (kind: string, at: string, actorId: string, subjectId: string | null, name: string) => ({
        kind, createdAt: new Date(at), actorId, subjectId, actor: { displayName: name }, subject: subjectId ? { displayName: name } : null, before: null, after: { version: 2 },
      });
      prisma.groupEvent.findMany.mockResolvedValue([
        ev('rights_consented', '2026-12-09T10:00:00.000Z', 'acc-yuki', 'acc-yuki', 'Yuki Moreau'),
        ev('rights_changed', '2026-12-08T10:00:00.000Z', 'acc-me', null, 'Moi'),
      ]);
      const res = await service.getMembers('acc-me', 'lames-de-brume');
      expect(res.activity).toEqual([
        { kind: 'rights_consented', at: '2026-12-09T10:00:00.000Z', actorName: 'Yuki Moreau', targetName: null, creatorRole: null, rightsVersion: 2 },
        { kind: 'rights_changed', at: '2026-12-08T10:00:00.000Z', actorName: 'Moi', targetName: null, creatorRole: null, rightsVersion: 2, rightsChange: { granted: [], withdrawn: [] } },
      ]);
    });

    it('merges the group history into the activity: who changed what for whom, newest first', async () => {
      prisma.invitation.findMany.mockResolvedValue([
        {
          status: 'pending',
          createdAt: new Date('2026-12-01T10:00:00.000Z'),
          respondedAt: null,
          fromUser: { displayName: 'Moi' },
          toUser: { displayName: 'Léa Bonnet', profile: null },
        },
      ]);
      const ev = (kind: string, at: string, o: Record<string, unknown> = {}) => ({
        kind,
        createdAt: new Date(at),
        actorId: 'acc-me',
        subjectId: 'acc-yuki',
        actor: { displayName: 'Moi' },
        subject: { displayName: 'Yuki Moreau' },
        before: null,
        after: null,
        ...o,
      });
      prisma.groupEvent.findMany.mockResolvedValue([
        ev('removed', '2026-12-09T10:00:00.000Z', { before: { groupRole: 'member', permissions: [], sharePct: 10 } }),
        ev('share_changed', '2026-12-08T10:00:00.000Z', { before: { sharePct: 0 }, after: { sharePct: 10 } }),
        ev('role_changed', '2026-12-07T10:00:00.000Z', { before: { role: 'dessinateur' }, after: { role: 'lettreur' } }),
        ev('role_changed', '2026-12-06T10:00:00.000Z', { before: { permissions: ['ecriture'] }, after: { permissions: [] } }),
        ev('leader_changed', '2026-12-05T10:00:00.000Z', { before: { groupRole: 'member' }, after: { groupRole: 'coleader' } }),
        // Their own move: no target — and a deleted account (SetNull) still reads as someone.
        ev('left', '2026-12-04T10:00:00.000Z', { actorId: null, subjectId: null, actor: null, subject: null }),
      ]);

      const res = await service.getMembers('acc-me', 'lames-de-brume');
      expect(prisma.groupEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { workId: 'work-1' }, orderBy: { createdAt: 'desc' }, take: 20 }),
      );
      expect(res.activity).toEqual([
        { kind: 'removed', at: '2026-12-09T10:00:00.000Z', actorName: 'Moi', targetName: 'Yuki Moreau', creatorRole: null },
        {
          kind: 'share_changed',
          at: '2026-12-08T10:00:00.000Z',
          actorName: 'Moi',
          targetName: 'Yuki Moreau',
          creatorRole: null,
          share: { from: 0, to: 10 },
        },
        { kind: 'role_changed', at: '2026-12-07T10:00:00.000Z', actorName: 'Moi', targetName: 'Yuki Moreau', creatorRole: 'lettreur' },
        {
          kind: 'role_changed',
          at: '2026-12-06T10:00:00.000Z',
          actorName: 'Moi',
          targetName: 'Yuki Moreau',
          creatorRole: null,
          permissions: [],
        },
        {
          kind: 'leader_changed',
          at: '2026-12-05T10:00:00.000Z',
          actorName: 'Moi',
          targetName: 'Yuki Moreau',
          creatorRole: null,
          groupRole: 'coleader',
        },
        { kind: 'left', at: '2026-12-04T10:00:00.000Z', actorName: 'Quelqu’un', targetName: null, creatorRole: null },
        { kind: 'invited', at: '2026-12-01T10:00:00.000Z', actorName: 'Moi', targetName: 'Léa Bonnet', creatorRole: 'scenariste' },
      ]);
    });

    it('404s an unknown slug', async () => {
      prisma.project.findUnique.mockResolvedValue(null);
      await expect(service.getMembers('acc-me', 'nope')).rejects.toThrow(NotFoundException);
    });

    it('403s a non-member on a public project, 404s on a private one (no existence leak)', async () => {
      setProject(PROJECT(undefined, { visibility: 'public' }));
      await expect(service.getMembers('acc-stranger', 'lames-de-brume')).rejects.toThrow(ForbiddenException);
      setProject(PROJECT());
      await expect(service.getMembers('acc-stranger', 'lames-de-brume')).rejects.toThrow(NotFoundException);
    });
  });

  // ── PATCH /members/:id ─────────────────────────────────────────────────────
  describe('updateMember', () => {
    it('a leader promotes a member to co-leader', async () => {
      await service.updateMember('acc-me', 'wc-yuki', { groupRole: 'coleader' });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-yuki' }, data: { groupRole: 'coleader' } });
    });

    // « Every such change lands in an append-only history the whole group can read » — written in
    // the SAME transaction as the change, so neither can exist without the other.
    it('records the leadership change in the group history, in the same transaction', async () => {
      const order: string[] = [];
      prisma.$transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
        order.push('tx-open');
        const r = await cb(prisma);
        order.push('tx-close');
        return r;
      });
      prisma.workCreator.update.mockImplementation(async () => order.push('update'));
      prisma.groupEvent.createMany.mockImplementation(async () => order.push('event'));

      await service.updateMember('acc-me', 'wc-yuki', { groupRole: 'coleader' });
      expect(prisma.groupEvent.createMany).toHaveBeenCalledWith({
        data: [
          {
            projectId: 'proj-1',
        workId: 'work-1',
            actorId: 'acc-me',
            subjectId: 'acc-yuki',
            kind: 'leader_changed',
            before: { groupRole: 'member' },
            after: { groupRole: 'coleader' },
          },
        ],
      });
      expect(order).toEqual(['tx-open', 'update', 'event', 'tx-close']);
    });

    it('records a craft / permission change as role_changed, with only the fields that moved', async () => {
      await service.updateMember('acc-me', 'wc-yuki', { creatorRole: 'lettreur', permissions: ['corrections', 'ecriture'] });
      expect(prisma.groupEvent.createMany).toHaveBeenCalledWith({
        data: [
          {
            projectId: 'proj-1',
        workId: 'work-1',
            actorId: 'acc-me',
            subjectId: 'acc-yuki',
            kind: 'role_changed',
            before: { role: 'dessinateur' },
            after: { role: 'lettreur' },
          },
        ],
      });
    });

    it('writes no history for a no-op patch', async () => {
      await service.updateMember('acc-me', 'wc-yuki', { groupRole: 'member', permissions: ['ecriture', 'corrections'] });
      expect(prisma.groupEvent.createMany).not.toHaveBeenCalled();
    });

    it('a co-leader may edit permissions and promote a member to co-leader', async () => {
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' }), YUKI({ id: 'wc-lea', accountId: 'acc-lea', order: 2 })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-lea', workId: 'work-1', accountId: 'acc-lea', groupRole: 'member', sharePct: 0 });
      await service.updateMember('acc-yuki', 'wc-lea', { permissions: ['fusion'] });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-lea' }, data: { permissions: ['fusion'] } });
    });

    // Owner decision 2026-12-15 (Q2): the « Fusion » toggle. The group's managers (owner, leaders, co-leaders; fix
    // round 1 ruling) grant or revoke it per member; leadership always holds it; nobody grants a right to themselves;
    // every change lands in the group history.
    describe('the « Fusion » right', () => {
      const LEA = (o: Record<string, unknown> = {}) =>
        YUKI({ id: 'wc-lea', accountId: 'acc-lea', order: 2, account: { id: 'acc-lea', displayName: 'Léa', avatar: null, profileSlug: 'lea' }, ...o });

      it('a leader grants it to a member, written to the group history as a role change', async () => {
        await service.updateMember('acc-me', 'wc-yuki', { permissions: ['ecriture', 'corrections', 'fusion'] });
        expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-yuki' }, data: { permissions: ['ecriture', 'corrections', 'fusion'] } });
        expect(prisma.groupEvent.createMany).toHaveBeenCalledWith({
          data: [
            expect.objectContaining({
              actorId: 'acc-me',
              subjectId: 'acc-yuki',
              kind: 'role_changed',
              before: { permissions: ['ecriture', 'corrections'] },
              after: { permissions: ['ecriture', 'corrections', 'fusion'] },
            }),
          ],
        });
      });

      it('a leader who is not the owner revokes it', async () => {
        setProject(PROJECT([CREATOR({ groupRole: 'member' }), YUKI({ groupRole: 'leader' }), LEA({ permissions: ['ecriture', 'fusion'] })], { ownerId: 'acc-other' }));
        prisma.workCreator.findUnique.mockResolvedValue({ workId: 'work-1' });
        await service.updateMember('acc-yuki', 'wc-lea', { permissions: ['ecriture'] });
        expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-lea' }, data: { permissions: ['ecriture'] } });
      });

      it('a co-leader grants or revokes it too (the « gérer le groupe » gate)', async () => {
        setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' }), LEA()]));
        prisma.workCreator.findUnique.mockResolvedValue({ workId: 'work-1' });
        await service.updateMember('acc-yuki', 'wc-lea', { permissions: ['ecriture', 'corrections', 'fusion'] });
        expect(prisma.workCreator.update).toHaveBeenLastCalledWith({ where: { id: 'wc-lea' }, data: { permissions: ['ecriture', 'corrections', 'fusion'] } });
        setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' }), LEA({ permissions: ['ecriture', 'fusion'] })]));
        await service.updateMember('acc-yuki', 'wc-lea', { permissions: ['ecriture'] });
        expect(prisma.workCreator.update).toHaveBeenLastCalledWith({ where: { id: 'wc-lea' }, data: { permissions: ['ecriture'] } });
      });

      it('a plain member cannot touch it (403, the manage gate)', async () => {
        await expect(service.updateMember('acc-yuki', 'wc-yuki', { permissions: ['ecriture', 'corrections', 'fusion'] })).rejects.toThrow(ForbiddenException);
        expect(prisma.workCreator.update).not.toHaveBeenCalled();
      });

      it('nobody grants a right to themselves: a leader adding « Fusion » to their own row is refused', async () => {
        setProject(PROJECT([CREATOR({ groupRole: 'member' }), YUKI({ groupRole: 'leader', permissions: ['ecriture'] })], { ownerId: 'acc-other' }));
        prisma.workCreator.findUnique.mockResolvedValue({ workId: 'work-1' });
        await expect(service.updateMember('acc-yuki', 'wc-yuki', { permissions: ['ecriture', 'fusion'] })).rejects.toThrow(
          new ForbiddenException('Personne ne peut s’accorder un droit à soi-même.'),
        );
        expect(prisma.workCreator.update).not.toHaveBeenCalled();
      });

      it('…nor a co-leader any other right on their own row (it would outlive stepping down)', async () => {
        setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader', permissions: ['corrections'] })]));
        await expect(service.updateMember('acc-yuki', 'wc-yuki', { permissions: ['corrections', 'ecriture'] })).rejects.toThrow(ForbiddenException);
        expect(prisma.workCreator.update).not.toHaveBeenCalled();
      });

      it('the history says whether « Fusion » alone was granted or revoked', async () => {
        const ev = (at: string, before: string[], after: string[]) => ({
          kind: 'role_changed',
          createdAt: new Date(at),
          actorId: 'acc-me',
          subjectId: 'acc-yuki',
          actor: { displayName: 'Moi' },
          subject: { displayName: 'Yuki Moreau' },
          before: { permissions: before },
          after: { permissions: after },
        });
        prisma.groupEvent.findMany.mockResolvedValue([
          ev('2026-12-08T10:00:00.000Z', ['ecriture', 'corrections', 'fusion'], []), // « Lecture seule »: a role change, not a toggle
          ev('2026-12-07T10:00:00.000Z', ['ecriture', 'fusion'], ['ecriture']),
          ev('2026-12-06T10:00:00.000Z', ['ecriture'], ['ecriture', 'fusion']),
          ev('2026-12-05T10:00:00.000Z', ['ecriture', 'corrections'], ['ecriture']),
        ]);
        const res = await service.getMembers('acc-me', 'lames-de-brume');
        expect(res.activity.map((a) => a.fusion)).toEqual([undefined, false, true, undefined]);
      });
    });

    it('403s a plain member (not a group manager)', async () => {
      await expect(service.updateMember('acc-yuki', 'wc-yuki', { permissions: [] })).rejects.toThrow(
        new ForbiddenException('Réservé aux responsables de groupe.'),
      );
    });

    it('403s a co-leader granting leadership (only a leader may touch the leader status)', async () => {
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' }), YUKI({ id: 'wc-lea', accountId: 'acc-lea', order: 2 })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-lea', workId: 'work-1', accountId: 'acc-lea', groupRole: 'member', sharePct: 0 });
      await expect(service.updateMember('acc-yuki', 'wc-lea', { groupRole: 'leader' })).rejects.toThrow(
        new ForbiddenException('Seule une personne responsable de groupe peut modifier le statut de responsable.'),
      );
    });

    it('403s a co-leader demoting a leader', async () => {
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' }), YUKI({ id: 'wc-lea', accountId: 'acc-lea', order: 2, groupRole: 'leader' })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-lea', workId: 'work-1', accountId: 'acc-lea', groupRole: 'leader', sharePct: 0 });
      await expect(service.updateMember('acc-yuki', 'wc-lea', { groupRole: 'member' })).rejects.toThrow(ForbiddenException);
    });

    it('400s the demotion of the last leader (self-demotion included)', async () => {
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-owner', workId: 'work-1', accountId: 'acc-me', groupRole: 'leader', sharePct: 100 });
      await expect(service.updateMember('acc-me', 'wc-owner', { groupRole: 'member' })).rejects.toThrow(
        new BadRequestException('Le groupe doit garder au moins une personne responsable.'),
      );
    });

    // CLAUDE.md « nothing consequential is unilateral »: stepping down is the leader's own call.
    it('a leader may step down when another leader remains', async () => {
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'leader' })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'leader', sharePct: 0 });
      await service.updateMember('acc-yuki', 'wc-yuki', { groupRole: 'member' });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-yuki' }, data: { groupRole: 'member' } });
    });

    // CLAUDE.md « a leader / co-leader is demoted only with their consent or all other leaders' »: a proposal.
    it('demoting ANOTHER leader opens a proposal: nothing written, they and the other leaders are asked', async () => {
      const lea = YUKI({ id: 'wc-lea', accountId: 'acc-lea', order: 2, groupRole: 'coleader', account: { id: 'acc-lea', displayName: 'Léa', avatar: null, profileSlug: 'lea' } });
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'leader' }), lea]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'leader', sharePct: 0 });
      prisma.workCreator.findMany.mockResolvedValue([
        { accountId: 'acc-me', groupRole: 'leader' },
        { accountId: 'acc-yuki', groupRole: 'leader' },
        { accountId: 'acc-lea', groupRole: 'coleader' },
      ]);
      await service.updateMember('acc-me', 'wc-yuki', { groupRole: 'member' });
      expect(prisma.workCreator.update).not.toHaveBeenCalled();
      expect(prisma.groupProposal.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ kind: 'demote', proposerId: 'acc-me', subjectId: 'acc-yuki', toGroupRole: 'member', expiresAt: expect.any(Date) }),
      });
      expect(prisma.groupProposalConsent.create).toHaveBeenCalledWith({ data: { proposalId: 'prop-1', accountId: 'acc-me', decision: 'accept' } });
      expect(notifications.create.mock.calls.map((c: [{ recipientId: string }]) => c[0].recipientId).sort()).toEqual(['acc-lea', 'acc-yuki']);
    });

    it('a co-leader may step down to member', async () => {
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'coleader', sharePct: 0 });
      await service.updateMember('acc-yuki', 'wc-yuki', { groupRole: 'member' });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-yuki' }, data: { groupRole: 'member' } });
    });

    // Studio 5B « Rôle » menu — Scénario / Dessin / Lettrage set the credit on THIS work.
    it('sets the member craft (WorkCreator.role) from the « Rôle » menu', async () => {
      await service.updateMember('acc-me', 'wc-yuki', { creatorRole: 'lettreur', permissions: ['ecriture', 'corrections'] });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({
        where: { id: 'wc-yuki' },
        data: { role: 'lettreur', permissions: ['ecriture', 'corrections'] },
      });
    });

    it('400s an unknown craft', async () => {
      await expect(service.updateMember('acc-me', 'wc-yuki', { creatorRole: 'coloriste' as never })).rejects.toThrow(
        new BadRequestException('Rôle invalide.'),
      );
    });

    it('400s an unknown role or permission value (never trusts the client)', async () => {
      await expect(service.updateMember('acc-me', 'wc-yuki', { groupRole: 'admin' as never })).rejects.toThrow(BadRequestException);
      await expect(service.updateMember('acc-me', 'wc-yuki', { permissions: ['publish'] as never })).rejects.toThrow(BadRequestException);
    });

    it('404s an unknown member id', async () => {
      prisma.workCreator.findUnique.mockResolvedValue(null);
      await expect(service.updateMember('acc-me', 'wc-nope', { permissions: [] })).rejects.toThrow(
        new NotFoundException('Membre introuvable'),
      );
    });
  });

  // Owner decision 2026-12-15 (Q14): no cooldown, but permission / role / « Fusion » changes are rate limited per
  // actor and project with the platform's Redis counter (fail-closed, like every other limiter).
  describe('updateMember rate limit', () => {
    let redis: { incrOrThrow: jest.Mock; expire: jest.Mock };
    beforeEach(() => {
      redis = { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn().mockResolvedValue(undefined) };
      service = new MembersService(prisma as unknown as PrismaService, notifications as unknown as NotificationsService, redis as never);
    });

    it('counts each change per actor AND project, the window starting with the first', async () => {
      await service.updateMember('acc-me', 'wc-yuki', { groupRole: 'coleader' });
      expect(redis.incrOrThrow).toHaveBeenCalledWith('rl:group-perm:acc-me:proj-1');
      expect(redis.expire).toHaveBeenCalledWith('rl:group-perm:acc-me:proj-1', 3600);
    });

    it('429s past 30 changes in the hour, before writing anything', async () => {
      redis.incrOrThrow.mockResolvedValue(31);
      await expect(service.updateMember('acc-me', 'wc-yuki', { permissions: ['ecriture', 'corrections', 'fusion'] })).rejects.toMatchObject({
        status: 429,
        response: expect.objectContaining({ error: 'RATE_LIMITED', message: 'Trop de changements de droits sur ce projet. Réessayez plus tard.' }),
      });
      expect(prisma.workCreator.update).not.toHaveBeenCalled();
      expect(prisma.groupEvent.createMany).not.toHaveBeenCalled();
    });

    it('fails closed when Redis is down', async () => {
      redis.incrOrThrow.mockRejectedValue(new Error('redis down'));
      await expect(service.updateMember('acc-me', 'wc-yuki', { groupRole: 'coleader' })).rejects.toMatchObject({ status: 429 });
      expect(prisma.workCreator.update).not.toHaveBeenCalled();
    });

    it('an invalid body (400) or a refused self-grant (403) never spends the budget', async () => {
      await expect(service.updateMember('acc-me', 'wc-yuki', { permissions: ['publish'] as never })).rejects.toThrow(BadRequestException);
      await expect(service.updateMember('acc-me', 'wc-owner', { permissions: ['ecriture', 'corrections', 'fusion'] })).rejects.toThrow(ForbiddenException);
      expect(redis.incrOrThrow).not.toHaveBeenCalled();
    });

    it('a refused caller (not a manager) never spends the budget', async () => {
      await expect(service.updateMember('acc-yuki', 'wc-yuki', { permissions: [] })).rejects.toThrow(ForbiddenException);
      expect(redis.incrOrThrow).not.toHaveBeenCalled();
    });
  });

  // ── DELETE /members/:id ────────────────────────────────────────────────────
  describe('revokeMember', () => {
    // CLAUDE.md « WorkCreator is RETIRED, never deleted »: the credit (role, order) stays on the work;
    // access, permissions and the share of FUTURE revenue go.
    it('RETIRES the row (never deletes it) and transfers its share to the owner in one transaction', async () => {
      setProject(PROJECT([CREATOR({ sharePct: 60 }), YUKI({ sharePct: 40 })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'member', sharePct: 40 });
      await service.revokeMember('acc-me', 'wc-yuki');
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.workCreator.delete).not.toHaveBeenCalled();
      expect(prisma.workCreator.updateMany).toHaveBeenCalledWith({
        where: { id: 'wc-yuki', retiredAt: null },
        data: { retiredAt: expect.any(Date), groupRole: 'member', permissions: [], sharePct: 0 },
      });
      // T-API-8 (N2): atomic increment, never a precomputed sum read outside the transaction —
      // two concurrent revokes would otherwise lose one transfer and break the "sum = 100" invariant.
      expect(prisma.workCreator.update).toHaveBeenCalledWith({
        where: { id: 'wc-owner' },
        data: { sharePct: { increment: 40 } },
      });
    });

    it('MR-1: a removal pins the split it ends (the removed member keeps what was earned under it) and versions the new one', async () => {
      setProject(PROJECT([CREATOR({ sharePct: 60 }), YUKI({ sharePct: 40 })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'member', sharePct: 40 });
      prisma.workCreator.findMany
        .mockResolvedValueOnce([
          { accountId: 'acc-me', sharePct: 60 },
          { accountId: 'acc-yuki', sharePct: 40 },
        ]) // before
        .mockResolvedValueOnce([{ accountId: 'acc-me', sharePct: 100 }]); // after
      prisma.revenueSplit.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: 'split-v1',
        version: 1,
        shares: [
          { accountId: 'acc-me', pct: 60 },
          { accountId: 'acc-yuki', pct: 40 },
        ],
      });
      await service.revokeMember('acc-me', 'wc-yuki');
      expect(prisma.revenueSplit.create.mock.calls.map((c: [{ data: { version: number } }]) => c[0].data.version)).toEqual([1, 2]);
      expect(prisma.revenueSplit.create).toHaveBeenLastCalledWith({
        data: { scope: 'project', scopeId: 'work-1', version: 2, shares: [{ accountId: 'acc-me', pct: 100 }] },
      });
    });

    it('locks Project, then Work, then the live credits, before any read or write of the shares (MR-7 carry)', async () => {
      setProject(PROJECT([CREATOR({ sharePct: 60 }), YUKI({ sharePct: 40 })]));
      await service.revokeMember('acc-me', 'wc-yuki');
      const sql = prisma.$queryRaw.mock.calls.map((c: [TemplateStringsArray]) => c[0].join('?'));
      expect(sql.slice(0, 3)).toEqual([
        'SELECT "id" FROM "Project" WHERE "id" = ?::uuid FOR NO KEY UPDATE',
        'SELECT "id" FROM "Work" WHERE "id" = ?::uuid FOR NO KEY UPDATE',
        'SELECT "id" FROM "WorkCreator" WHERE "workId" = ?::uuid AND "retiredAt" IS NULL ORDER BY "id" FOR UPDATE',
      ]);
      expect(prisma.$queryRaw.mock.invocationCallOrder[2]).toBeLessThan(prisma.workCreator.updateMany.mock.invocationCallOrder[0]);
    });

    it('MR-7 fix round 1: the project passed on since the read (an erasure): the share goes to the owner of NOW, never to the revoked member as owner', async () => {
      setProject(PROJECT([CREATOR({ sharePct: 60 }), YUKI({ sharePct: 40 })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'member', sharePct: 40 });
      prisma.project.findUnique.mockResolvedValueOnce({ ownerId: 'acc-heir' }); // the in-transaction re-read
      prisma.workCreator.findFirst.mockResolvedValue({ id: 'wc-heir' });
      await service.revokeMember('acc-me', 'wc-yuki');
      expect(prisma.workCreator.findFirst).toHaveBeenCalledWith({ where: { workId: 'work-1', accountId: 'acc-heir', retiredAt: null }, select: { id: true } });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-heir' }, data: { sharePct: { increment: 40 } } });

      prisma.project.findUnique.mockResolvedValueOnce({ ownerId: 'acc-yuki' });
      await expect(service.revokeMember('acc-me', 'wc-yuki')).rejects.toThrow('Impossible de révoquer la personne propriétaire du projet.');
    });

    it('records the removal in the group history — what they held, by whom', async () => {
      setProject(PROJECT([CREATOR({ sharePct: 60 }), YUKI({ sharePct: 40 })]));
      // The share it leaves is re-read under the locks (MR-7 carry): what it holds at that moment (the row, its rights).
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'member', permissions: ['ecriture', 'corrections'], sharePct: 40 });
      await service.revokeMember('acc-me', 'wc-yuki');
      expect(prisma.groupEvent.create).toHaveBeenCalledWith({
        data: {
          projectId: 'proj-1',
        workId: 'work-1',
          actorId: 'acc-me',
          subjectId: 'acc-yuki',
          kind: 'removed',
          before: { groupRole: 'member', permissions: ['ecriture', 'corrections'], sharePct: 40 },
        },
      });
    });

    it('a concurrent second revoke of the same member changes nothing (no double share transfer)', async () => {
      setProject(PROJECT([CREATOR({ sharePct: 60 }), YUKI({ sharePct: 40 })]));
      prisma.workCreator.updateMany.mockResolvedValue({ count: 0 }); // already retired under us
      await expect(service.revokeMember('acc-me', 'wc-yuki')).rejects.toThrow(new NotFoundException('Membre introuvable'));
      expect(prisma.workCreator.update).not.toHaveBeenCalled();
      expect(prisma.groupEvent.create).not.toHaveBeenCalled();
    });

    // R2-1c (review BLK-1): revocation must EVICT the member from the project's Discussion thread
    // here, in the same transaction — MC-9's own /conversations/:id/messages gates on the
    // participant row alone, so leaving it behind kept a revoked co-author reading AND writing the
    // team thread until some OTHER member happened to reopen the tab.
    it('R2-1c: removes the revoked member from the project thread, in the same transaction', async () => {
      await service.revokeMember('acc-me', 'wc-yuki');
      expect(prisma.conversation.findUnique).toHaveBeenCalledWith({
        where: { projectId: 'proj-1' },
        select: { id: true },
      });
      expect(prisma.conversationParticipant.deleteMany).toHaveBeenCalledWith({
        where: { conversationId: 'conv-1', accountId: 'acc-yuki' },
      });
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('R2-1c: a project that has no thread yet still revokes cleanly', async () => {
      prisma.conversation.findUnique.mockResolvedValue(null);
      await service.revokeMember('acc-me', 'wc-yuki');
      expect(prisma.workCreator.updateMany).toHaveBeenCalled();
      expect(prisma.conversationParticipant.deleteMany).not.toHaveBeenCalled();
    });

    it('notifies the revoked member (F-5)', async () => {
      await service.revokeMember('acc-me', 'wc-yuki');
      expect(notifications.create).toHaveBeenCalledWith({
        recipientId: 'acc-yuki',
        type: 'project_activity',
        refId: 'proj-1',
        sourceUserId: 'acc-me',
        message: 'Vous ne faites plus partie du groupe « Lames de brume »',
      });
    });

    it('400s revoking the project owner', async () => {
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-owner', workId: 'work-1', accountId: 'acc-me', groupRole: 'leader', sharePct: 100 });
      await expect(service.revokeMember('acc-me', 'wc-owner')).rejects.toThrow(
        new BadRequestException('Impossible de révoquer la personne propriétaire du projet.'),
      );
    });

    it('400s a revoke that would leave the group without a leader', async () => {
      setProject(PROJECT([CREATOR({ groupRole: 'coleader' }), YUKI({ groupRole: 'leader' })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'leader', sharePct: 0 });
      await expect(service.revokeMember('acc-yuki', 'wc-yuki')).rejects.toThrow(
        new BadRequestException('Le groupe doit garder au moins une personne responsable.'),
      );
    });

    it('403s a co-leader revoking a leader', async () => {
      setProject(
        PROJECT([
          CREATOR({ groupRole: 'leader' }),
          YUKI({ groupRole: 'coleader' }),
          YUKI({ id: 'wc-lea', accountId: 'acc-lea', order: 2, groupRole: 'leader' }),
        ]),
      );
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-lea', workId: 'work-1', accountId: 'acc-lea', groupRole: 'leader', sharePct: 0 });
      await expect(service.revokeMember('acc-yuki', 'wc-lea')).rejects.toThrow(ForbiddenException);
    });

    it('403s a plain member removing SOMEONE ELSE', async () => {
      setProject(PROJECT([CREATOR(), YUKI(), YUKI({ id: 'wc-lea', accountId: 'acc-lea', order: 2 })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-lea', workId: 'work-1', accountId: 'acc-lea', groupRole: 'member', sharePct: 0 });
      await expect(service.revokeMember('acc-yuki', 'wc-lea')).rejects.toThrow(ForbiddenException);
      expect(prisma.workCreator.updateMany).not.toHaveBeenCalled();
    });

    // Leaving is everyone's own call — it needs no « gérer le groupe » right. Their credit stays, their
    // share goes back to the owner, and the group reads « X a quitté le projet ».
    it('a plain member may leave the project themself', async () => {
      setProject(PROJECT([CREATOR({ sharePct: 70 }), YUKI({ sharePct: 30 })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'member', sharePct: 30 });
      await service.revokeMember('acc-yuki', 'wc-yuki');
      expect(prisma.workCreator.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'wc-yuki', retiredAt: null } }));
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-owner' }, data: { sharePct: { increment: 30 } } });
      expect(prisma.groupEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'left', actorId: 'acc-yuki', subjectId: 'acc-yuki' }) });
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('removing ANOTHER co-leader opens a proposal (their consent or every other leader\'s): nothing retired yet', async () => {
      const lea = YUKI({ id: 'wc-lea', accountId: 'acc-lea', order: 2, groupRole: 'coleader' });
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' }), lea]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'coleader', sharePct: 0 });
      prisma.workCreator.findMany.mockResolvedValue([
        { accountId: 'acc-me', groupRole: 'leader' },
        { accountId: 'acc-yuki', groupRole: 'coleader' },
        { accountId: 'acc-lea', groupRole: 'coleader' },
      ]);
      await service.revokeMember('acc-me', 'wc-yuki');
      expect(prisma.workCreator.updateMany).not.toHaveBeenCalled();
      expect(prisma.groupProposal.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'revoke', subjectId: 'acc-yuki' }) });
      expect(prisma.groupEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'proposal_made', subjectId: 'acc-yuki' }) });
    });

    it('a co-leader may leave the project themself', async () => {
      setProject(PROJECT([CREATOR(), YUKI({ groupRole: 'coleader' })]));
      prisma.workCreator.findUnique.mockResolvedValue({ id: 'wc-yuki', workId: 'work-1', accountId: 'acc-yuki', groupRole: 'coleader', sharePct: 0 });
      await service.revokeMember('acc-yuki', 'wc-yuki');
      expect(prisma.workCreator.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'wc-yuki', retiredAt: null } }));
      // Their own move is a departure, not a removal — and nobody is told they were removed.
      expect(prisma.groupEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'left', actorId: 'acc-yuki', subjectId: 'acc-yuki' }) });
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('404s an unknown member id', async () => {
      prisma.workCreator.findUnique.mockResolvedValue(null);
      await expect(service.revokeMember('acc-me', 'wc-nope')).rejects.toThrow(NotFoundException);
    });
  });

  // ── PATCH /projects/:slug/revenue-split ────────────────────────────────────
  describe('updateRevenueSplit', () => {
    it('writes every share in one transaction when the total is 100 and only the caller gives', async () => {
      prisma.workCreator.findMany.mockResolvedValue([
        { id: 'wc-owner', accountId: 'acc-me', sharePct: 100 },
        { id: 'wc-yuki', accountId: 'acc-yuki', sharePct: 0 },
      ]);
      await service.updateRevenueSplit('acc-me', 'lames-de-brume', {
        shares: [
          { memberId: 'wc-owner', pct: 60 },
          { memberId: 'wc-yuki', pct: 40 },
        ],
      });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-owner' }, data: { sharePct: 60 } });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-yuki' }, data: { sharePct: 40 } });
      expect(prisma.$transaction).toHaveBeenCalled();
      // Still a proposal on the record (who proposed it), born applied: it needed nobody's consent.
      expect(prisma.groupProposal.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'split', proposerId: 'acc-me', expiresAt: null }) });
      expect(prisma.groupProposal.update).toHaveBeenCalledWith({ where: { id: 'prop-1' }, data: expect.objectContaining({ status: 'applied' }) });
      // The split is between CURRENT members: a retired row is not owed a share of future revenue.
      expect(prisma.workCreator.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workId: 'work-1', retiredAt: null } }));
    });

    it('records each share that moved in the group history (and only those)', async () => {
      prisma.workCreator.findMany.mockResolvedValue([
        { id: 'wc-owner', accountId: 'acc-me', sharePct: 60 },
        { id: 'wc-yuki', accountId: 'acc-yuki', sharePct: 40 },
        { id: 'wc-lea', accountId: 'acc-lea', sharePct: 0 },
      ]);
      await service.updateRevenueSplit('acc-me', 'lames-de-brume', {
        shares: [
          { memberId: 'wc-owner', pct: 50 },
          { memberId: 'wc-yuki', pct: 40 },
          { memberId: 'wc-lea', pct: 10 },
        ],
      });
      const event = (subjectId: string, from: number, to: number) => ({
        projectId: 'proj-1',
        workId: 'work-1',
        actorId: 'acc-me',
        subjectId,
        kind: 'share_changed',
        before: { sharePct: from },
        after: { sharePct: to },
      });
      expect(prisma.groupEvent.createMany).toHaveBeenCalledWith({ data: [event('acc-me', 60, 50), event('acc-lea', 0, 10)] });
    });

    it('400s when the shares do not sum to 100', async () => {
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', {
          shares: [
            { memberId: 'wc-owner', pct: 60 },
            { memberId: 'wc-yuki', pct: 30 },
          ],
        }),
      ).rejects.toThrow(new BadRequestException('Le total des parts doit faire 100 %.'));
    });

    it('400s when a member is missing from the payload or unknown', async () => {
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', { shares: [{ memberId: 'wc-owner', pct: 100 }] }),
      ).rejects.toThrow(new BadRequestException('Chaque membre du groupe doit avoir une part.'));
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', {
          shares: [
            { memberId: 'wc-owner', pct: 50 },
            { memberId: 'wc-yuki', pct: 30 },
            { memberId: 'wc-ghost', pct: 20 },
          ],
        }),
      ).rejects.toThrow(new BadRequestException('Chaque membre du groupe doit avoir une part.'));
    });

    it('400s a non-integer or out-of-range percentage', async () => {
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', {
          shares: [
            { memberId: 'wc-owner', pct: 60.5 },
            { memberId: 'wc-yuki', pct: 39.5 },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', {
          shares: [
            { memberId: 'wc-owner', pct: 140 },
            { memberId: 'wc-yuki', pct: -40 },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    // CLAUDE.md « a change that reduces someone's share needs their consent »: a proposal that waits for them.
    it('a split that reduces ANOTHER member share waits for their consent: nothing written, they are asked', async () => {
      prisma.workCreator.findMany.mockResolvedValue([
        { id: 'wc-owner', accountId: 'acc-me', sharePct: 60 },
        { id: 'wc-yuki', accountId: 'acc-yuki', sharePct: 40 },
      ]);
      await service.updateRevenueSplit('acc-me', 'lames-de-brume', {
        shares: [
          { memberId: 'wc-owner', pct: 70 },
          { memberId: 'wc-yuki', pct: 30 },
        ],
      });
      expect(prisma.workCreator.update).not.toHaveBeenCalled();
      expect(prisma.groupProposal.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'split', expiresAt: expect.any(Date) }) });
      expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'acc-yuki', refId: 'prop-1' }));
    });

    it('409s while another split waits for consent', async () => {
      prisma.workCreator.findMany.mockResolvedValue([
        { id: 'wc-owner', accountId: 'acc-me', sharePct: 60 },
        { id: 'wc-yuki', accountId: 'acc-yuki', sharePct: 40 },
      ]);
      prisma.groupProposal.findFirst.mockResolvedValue({ id: 'prop-0' });
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', { shares: [{ memberId: 'wc-owner', pct: 70 }, { memberId: 'wc-yuki', pct: 30 }] }),
      ).rejects.toThrow(ConflictException);
    });

    it('lets a leader give from their own share', async () => {
      prisma.workCreator.findMany.mockResolvedValue([
        { id: 'wc-owner', accountId: 'acc-me', sharePct: 60 },
        { id: 'wc-yuki', accountId: 'acc-yuki', sharePct: 40 },
      ]);
      await service.updateRevenueSplit('acc-me', 'lames-de-brume', {
        shares: [
          { memberId: 'wc-owner', pct: 50 },
          { memberId: 'wc-yuki', pct: 50 },
        ],
      });
      expect(prisma.workCreator.update).toHaveBeenCalledWith({ where: { id: 'wc-yuki' }, data: { sharePct: 50 } });
    });

    it('403s a plain member', async () => {
      await expect(
        service.updateRevenueSplit('acc-yuki', 'lames-de-brume', {
          shares: [
            { memberId: 'wc-owner', pct: 60 },
            { memberId: 'wc-yuki', pct: 40 },
          ],
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    // MR-1 (pin the split in force, version the new one, earnings keep theirs): group-proposals.integration.spec.ts.

    // T-API-8 (N3) — validation and writes must see ONE snapshot.
    it('re-reads the member set INSIDE the transaction, under the group lock (not from the pre-transaction load)', async () => {
      const seen: string[] = [];
      prisma.$transaction.mockImplementation((cb: (tx: unknown) => Promise<unknown>) => {
        seen.push('tx-open');
        return cb({
          $queryRaw: jest.fn().mockImplementation(() => {
            seen.push('lock');
            return Promise.resolve([]);
          }),
          workCreator: {
            findMany: jest.fn().mockImplementation(() => {
              seen.push('member-set-read');
              return Promise.resolve([{ id: 'wc-owner', accountId: 'acc-me', sharePct: 100 }]); // shrank since the load
            }),
          },
        });
      });
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', { shares: [{ memberId: 'wc-owner', pct: 60 }, { memberId: 'wc-yuki', pct: 40 }] }),
      ).rejects.toThrow(new BadRequestException('Chaque membre du groupe doit avoir une part.'));
      // Project, then Work, then the live credit rows (CS-11 / erasure lock order), before the member set is read.
      expect(seen).toEqual(['tx-open', 'lock', 'lock', 'lock', 'member-set-read']);
    });

    it('400s (French) when a member was revoked mid-flight — never a raw P2025/500', async () => {
      prisma.$transaction.mockImplementation((cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn().mockResolvedValue([]),
          workCreator: {
            // The member set shrank between the page load and the save.
            findMany: jest.fn().mockResolvedValue([{ id: 'wc-owner' }]),
            update: jest.fn().mockResolvedValue({}),
          },
        }),
      );
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', {
          shares: [
            { memberId: 'wc-owner', pct: 60 },
            { memberId: 'wc-yuki', pct: 40 },
          ],
        }),
      ).rejects.toThrow(new BadRequestException('Chaque membre du groupe doit avoir une part.'));
    });

    it('maps a residual Prisma P2025 to the French 400 instead of a 500', async () => {
      prisma.$transaction.mockImplementation(() =>
        Promise.reject(Object.assign(new Error('Record to update not found.'), { code: 'P2025' })),
      );
      await expect(
        service.updateRevenueSplit('acc-me', 'lames-de-brume', {
          shares: [
            { memberId: 'wc-owner', pct: 60 },
            { memberId: 'wc-yuki', pct: 40 },
          ],
        }),
      ).rejects.toThrow(new BadRequestException('Membre introuvable'));
    });
  });

});

// ── CS-10 consent rules (pure) ───────────────────────────────────────────────
describe('group deciders and proposal outcomes', () => {
  it('groupDeciders: the owner and every current leader / co-leader, never a plain member (MC-3 Mode B unanimity)', () => {
    const project = { ownerId: 'o', work: { creators: [{ accountId: 'o', groupRole: 'member' }, { accountId: 'c', groupRole: 'coleader' }, { accountId: 'm', groupRole: 'member' }, { accountId: 'l', groupRole: 'leader' }] } };
    expect(groupDeciders(project).sort()).toEqual(['c', 'l', 'o']);
  });

  it('reducedBy: the members whose share goes down, a newcomer to the split included in nobody', () => {
    expect(reducedBy([{ accountId: 'a', pct: 60 }, { accountId: 'b', pct: 40 }, { accountId: 'c', pct: 0 }], [{ accountId: 'a', pct: 50 }, { accountId: 'b', pct: 40 }, { accountId: 'c', pct: 10 }])).toEqual(['a']);
  });

  const split = { id: 'p', kind: 'split', proposerId: 'l', subjectId: null, toGroupRole: null, before: [{ accountId: 'a', pct: 50 }, { accountId: 'b', pct: 50 }], shares: [{ accountId: 'a', pct: 40 }, { accountId: 'b', pct: 40 }, { accountId: 'l', pct: 20 }] };
  it('a split applies once every member it reduces accepted; any refusal closes it', () => {
    expect(proposalOutcome(split, [{ accountId: 'a', decision: 'accept' }], [])).toBeNull();
    expect(proposalOutcome(split, [{ accountId: 'a', decision: 'accept' }, { accountId: 'b', decision: 'accept' }], [])).toBe('apply');
    expect(proposalOutcome(split, [{ accountId: 'a', decision: 'accept' }, { accountId: 'b', decision: 'refuse' }], [])).toBe('refuse');
  });

  const demote = { id: 'p', kind: 'demote', proposerId: 'l', subjectId: 's', toGroupRole: 'member', before: null, shares: null };
  it('a demotion applies with the subject\'s consent or every other leader\'s; closed only when both paths are', () => {
    const l = { accountId: 'l', decision: 'accept' };
    expect(proposalOutcome(demote, [l, { accountId: 's', decision: 'accept' }], ['l', 'x'])).toBe('apply');
    expect(proposalOutcome(demote, [l, { accountId: 'x', decision: 'accept' }], ['l', 'x'])).toBe('apply');
    expect(proposalOutcome(demote, [l, { accountId: 's', decision: 'refuse' }], ['l', 'x'])).toBeNull();
    expect(proposalOutcome(demote, [l, { accountId: 'x', decision: 'refuse' }], ['l', 'x'])).toBeNull();
    expect(proposalOutcome(demote, [l, { accountId: 'x', decision: 'refuse' }, { accountId: 's', decision: 'refuse' }], ['l', 'x'])).toBe('refuse');
  });

  it('never unilateral: with no leader but the proposer, only the subject applies it (or refusing, closes it)', () => {
    const l = { accountId: 'l', decision: 'accept' };
    expect(proposalOutcome(demote, [l], ['l'])).toBeNull();
    expect(proposalOutcome(demote, [l, { accountId: 's', decision: 'accept' }], ['l'])).toBe('apply');
    expect(proposalOutcome(demote, [l, { accountId: 's', decision: 'refuse' }], ['l'])).toBe('refuse');
  });
});

// ── exported permission seam (CS-4/CS-5 now; CS-6/CS-7/CS-9/CS-16 later) ─────
describe('permission seam', () => {
  const project = {
    ownerId: 'acc-owner',
    work: {
      creators: [
        { accountId: 'acc-owner', groupRole: 'leader', permissions: [] },
        { accountId: 'acc-co', groupRole: 'coleader', permissions: [] },
        { accountId: 'acc-yuki', groupRole: 'member', permissions: ['ecriture'] },
      ],
    },
  };

  it('grants every permission to the owner, the leader and the co-leader', () => {
    expect(hasGroupPermission(project, 'acc-owner', 'fusion')).toBe(true);
    expect(hasGroupPermission(project, 'acc-co', 'fusion')).toBe(true);
  });

  it('grants a plain member only its stored toggles', () => {
    expect(hasGroupPermission(project, 'acc-yuki', 'ecriture')).toBe(true);
    expect(hasGroupPermission(project, 'acc-yuki', 'corrections')).toBe(false);
    expect(hasGroupPermission(project, 'acc-yuki', 'fusion')).toBe(false);
  });

  it('denies a non-member', () => {
    expect(hasGroupPermission(project, 'acc-stranger', 'ecriture')).toBe(false);
  });

  it('isGroupLeader is true for the owner and a leader row only (CS-16 delete gate)', () => {
    expect(isGroupLeader(project, 'acc-owner')).toBe(true);
    expect(isGroupLeader(project, 'acc-co')).toBe(false);
    expect(isGroupLeader(project, 'acc-yuki')).toBe(false);
  });

  // B8-R2 — the ONE definition of "can manage this group", shared by the members routes and by
  // MC-3's POST /invitations project gate.
  it('canManageProject: owner / leader / co-leader true, plain member and stranger false', () => {
    expect(canManageProject(project, 'acc-owner')).toBe(true);
    expect(canManageProject(project, 'acc-co')).toBe(true);
    expect(canManageProject({ ...project, ownerId: 'acc-x' }, 'acc-owner')).toBe(true); // leader row
    expect(canManageProject(project, 'acc-yuki')).toBe(false);
    expect(canManageProject(project, 'acc-stranger')).toBe(false);
  });

  it('canManageProject tolerates a project with no linked work', () => {
    expect(canManageProject({ ownerId: 'acc-owner', work: null }, 'acc-owner')).toBe(true);
    expect(canManageProject({ ownerId: 'acc-owner', work: null }, 'acc-yuki')).toBe(false);
  });
});
