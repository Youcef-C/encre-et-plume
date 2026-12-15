import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ChangeSubscriptionTierDto,
  PayoutMethodDto,
  PayoutsQueryDto,
  WithdrawDto,
  CreateDonationDto,
  MySubscriptionsQueryDto,
  RevenueActivityQueryDto,
  RevenuePageQueryDto,
  RevenueTrendQueryDto,
  SubscribersQueryDto,
  TierChangePreviewQueryDto,
  CreateFundingGoalDto,
  CreateSubscriptionDto,
  CreateSupportTierDto,
  DonationsQueryDto,
  SupportTiersQueryDto,
  ThankDonationDto,
  UpdateFundingGoalDto,
  UpdateSupportTierDto,
} from './payments.dto';

/** Every message a constraint can answer, for a payload that breaks all of them. */
async function messages(cls: new () => object, payload: object): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, payload));
  return errors.flatMap((e) => Object.values(e.constraints ?? {}));
}

const BROKEN = { filter: 'vip', sort: 'nom', scope: 'work', scopeId: 'x', tierId: 'y', id: 'z', name: 42, priceCents: 'cher', perks: 'tout', popular: 'oui', order: 'premier', title: 42, description: 7, targetCents: 'beaucoup', amountCents: 'dix', message: 42, cursor: 'apres' };

describe('payments DTOs answer in French (shown as-is by the support UI)', () => {
  it.each([
    ['CreateSupportTierDto', CreateSupportTierDto],
    ['UpdateSupportTierDto', UpdateSupportTierDto],
    ['CreateSubscriptionDto', CreateSubscriptionDto],
    ['SupportTiersQueryDto', SupportTiersQueryDto],
    ['CreateFundingGoalDto', CreateFundingGoalDto],
    ['UpdateFundingGoalDto', UpdateFundingGoalDto],
    ['CreateDonationDto', CreateDonationDto],
    ['DonationsQueryDto', DonationsQueryDto],
    ['ThankDonationDto', ThankDonationDto],
    ['ChangeSubscriptionTierDto', ChangeSubscriptionTierDto],
    ['SubscribersQueryDto', SubscribersQueryDto],
    ['MySubscriptionsQueryDto', MySubscriptionsQueryDto],
    ['TierChangePreviewQueryDto', TierChangePreviewQueryDto],
  ])('%s: no class-validator English default', async (_name, cls) => {
    const all = await messages(cls as new () => object, BROKEN);
    expect(all.length).toBeGreaterThan(0);
    for (const m of all) expect(m).not.toMatch(/\b(must|should|be a|longer|shorter|array|boolean|string|integer|UUID|one of)\b/i);
  });
});

describe('MR-3 donation amounts and messages (server-side bounds)', () => {
  const ok = { scope: 'project', scopeId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', amountCents: 2000 };

  it('whole euros from 1 € to 500 €; the message is optional', async () => {
    expect(await messages(CreateDonationDto, ok)).toEqual([]);
    expect(await messages(CreateDonationDto, { ...ok, amountCents: 100, message: 'Merci !' })).toEqual([]);
    expect(await messages(CreateDonationDto, { ...ok, amountCents: 50_000 })).toEqual([]);
    expect(await messages(CreateDonationDto, { ...ok, amountCents: 0 })).toContain('Le don minimum est de 1 €.');
    expect(await messages(CreateDonationDto, { ...ok, amountCents: -500 })).toContain('Le don minimum est de 1 €.');
    expect(await messages(CreateDonationDto, { ...ok, amountCents: 50_100 })).toContain('Le don ne peut pas dépasser 500 €.');
    expect(await messages(CreateDonationDto, { ...ok, amountCents: 1250 })).toContain('Le don se fait en euros entiers.');
  });

  it('a message of at most 500 characters; thanks need a non-empty body', async () => {
    expect(await messages(CreateDonationDto, { ...ok, message: 'x'.repeat(501) })).toContain('Le message ne peut pas dépasser 500 caractères.');
    expect(await messages(ThankDonationDto, { message: '' })).toContain('Écrivez votre message de remerciement.');
    expect(await messages(ThankDonationDto, { message: 'x'.repeat(4001) })).toContain('Le message ne peut pas dépasser 4000 caractères.');
    expect(await messages(ThankDonationDto, { message: 'Merci beaucoup !' })).toEqual([]);
  });

  it('the list query: no filter, or a scope with its id, and an optional cursor', async () => {
    expect(await messages(DonationsQueryDto, {})).toEqual([]);
    expect(await messages(DonationsQueryDto, { scope: 'profile', id: ok.scopeId, cursor: ok.scopeId })).toEqual([]);
    expect((await messages(DonationsQueryDto, { scope: 'profile' })).length).toBeGreaterThan(0);
    // An id names a scope only with its kind: alone it is refused (400), never silently ignored.
    expect(await messages(DonationsQueryDto, { id: ok.scopeId })).toContain('Soutien introuvable');
  });
});

describe('MR-4 queries', () => {
  const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  it('the roster: a scope, an optional segment, the one sort (contribution) and a numeric page offset', async () => {
    expect(await messages(SubscribersQueryDto, { scope: 'project', id })).toEqual([]);
    expect(await messages(SubscribersQueryDto, { scope: 'project', id, filter: 'at_risk', sort: 'contribution', cursor: '30' })).toEqual([]);
    expect(await messages(SubscribersQueryDto, { scope: 'project', id, filter: 'vip' })).toContain('Segment inconnu.');
    expect((await messages(SubscribersQueryDto, { scope: 'project', id, cursor: '-1' })).length).toBeGreaterThan(0);
  });

  it('a tier change names a tier', async () => {
    const seen = { prorationDate: 1_767_000_000, expectedAmountCents: 450, expectedPriceCents: 1200 };
    expect(await messages(ChangeSubscriptionTierDto, { tierId: id, ...seen })).toEqual([]);
    expect(await messages(ChangeSubscriptionTierDto, { ...seen })).toContain('Palier introuvable');
    // The preview the supporter saw is required: no change without the amount shown.
    expect(await messages(ChangeSubscriptionTierDto, { tierId: id })).toContain('Vérifiez le montant à payer avant de confirmer.');
    expect(await messages(ChangeSubscriptionTierDto, { tierId: id, ...seen, expectedAmountCents: -1 })).toContain('Vérifiez le montant à payer avant de confirmer.');
    expect(await messages(ChangeSubscriptionTierDto, { tierId: id, ...seen, prorationDate: 'maintenant' })).toContain('Vérifiez le montant à payer avant de confirmer.');
    expect(await messages(TierChangePreviewQueryDto, { tierId: 'x' })).toContain('Palier introuvable');
  });
});

describe('MR-5 « Revenus » queries', () => {
  const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  it('a numeric page offset for the projects; a (time, id) keyset for the activity', async () => {
    expect(await messages(RevenuePageQueryDto, {})).toEqual([]);
    expect(await messages(RevenuePageQueryDto, { cursor: '20' })).toEqual([]);
    expect(await messages(RevenuePageQueryDto, { cursor: '-1' })).toContain('Curseur de pagination invalide.');
    expect(await messages(RevenueActivityQueryDto, { cursor: `2026-12-01T10:00:00.000Z~${id}` })).toEqual([]);
    for (const cursor of ['20', `2026-12-01~${id}`, `2026-12-01T10:00:00.000Z~x'); DROP TABLE "Earning";--`]) {
      expect(await messages(RevenueActivityQueryDto, { cursor })).toContain('Curseur de pagination invalide.');
    }
  });

  it('the trend covers 1 to 24 months', async () => {
    expect(await messages(RevenueTrendQueryDto, {})).toEqual([]);
    expect(await messages(RevenueTrendQueryDto, { months: '8' })).toEqual([]);
    for (const months of ['0', '25', 'huit', '1.5']) {
      expect(await messages(RevenueTrendQueryDto, { months })).toContain('La période va de 1 à 24 mois.');
    }
  });
});

describe('MR-6 « Versements » bodies and queries', () => {
  const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  it('an IBAN is checked (format and checksum) before anything reaches the provider', async () => {
    expect(await messages(PayoutMethodDto, { iban: 'FR76 3000 6000 0112 3456 7890 189' })).toEqual([]);
    for (const iban of ['FR76 3000 6000 0112 3456 7890 188', 'pas un iban', '', 42]) {
      expect(await messages(PayoutMethodDto, { iban })).toContain("Cet IBAN n'est pas valide : vérifiez-le.");
    }
  });

  it('a withdrawal names the cents it confirmed: a positive integer', async () => {
    expect(await messages(WithdrawDto, { amountCents: 124_000 })).toEqual([]);
    for (const amountCents of [0, -5, 1.5, 'tout']) {
      expect(await messages(WithdrawDto, { amountCents })).toContain('Le montant du retrait est invalide.');
    }
  });

  it('the history pages on a (time, id) keyset', async () => {
    expect(await messages(PayoutsQueryDto, {})).toEqual([]);
    expect(await messages(PayoutsQueryDto, { cursor: `2026-12-01T10:00:00.000Z~${id}` })).toEqual([]);
    expect(await messages(PayoutsQueryDto, { cursor: '20' })).toContain('Curseur de pagination invalide.');
  });
});

describe('MR-7 fix round 1: subscribing asks for the withdrawal waiver (C. conso L221-28 13°, counsel review)', () => {
  const ok = { scope: 'project', scopeId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', tierId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c' };
  it('only an express « true » goes through; missing or false is refused in French', async () => {
    expect(await messages(CreateSubscriptionDto, { ...ok, withdrawalWaiver: true })).toEqual([]);
    for (const bad of [{ ...ok }, { ...ok, withdrawalWaiver: false }, { ...ok, withdrawalWaiver: 'true' }]) {
      expect(await messages(CreateSubscriptionDto, bad)).toEqual(["Cochez la case : vous demandez l'accès immédiat et renoncez à votre droit de rétractation."]);
    }
  });
});
