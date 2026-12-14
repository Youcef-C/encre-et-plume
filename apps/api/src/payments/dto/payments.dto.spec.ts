import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateFundingGoalDto, UpdateFundingGoalDto, CreateSubscriptionDto, CreateSupportTierDto, SupportTiersQueryDto, UpdateSupportTierDto } from './payments.dto';

/** Every message a constraint can answer, for a payload that breaks all of them. */
async function messages(cls: new () => object, payload: object): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, payload));
  return errors.flatMap((e) => Object.values(e.constraints ?? {}));
}

const BROKEN = { scope: 'work', scopeId: 'x', tierId: 'y', id: 'z', name: 42, priceCents: 'cher', perks: 'tout', popular: 'oui', order: 'premier', title: 42, description: 7, targetCents: 'beaucoup' };

describe('payments DTOs answer in French (shown as-is by the support UI)', () => {
  it.each([
    ['CreateSupportTierDto', CreateSupportTierDto],
    ['UpdateSupportTierDto', UpdateSupportTierDto],
    ['CreateSubscriptionDto', CreateSubscriptionDto],
    ['SupportTiersQueryDto', SupportTiersQueryDto],
    ['CreateFundingGoalDto', CreateFundingGoalDto],
    ['UpdateFundingGoalDto', UpdateFundingGoalDto],
  ])('%s: no class-validator English default', async (_name, cls) => {
    const all = await messages(cls as new () => object, BROKEN);
    expect(all.length).toBeGreaterThan(0);
    for (const m of all) expect(m).not.toMatch(/\b(must|should|be a|longer|shorter|array|boolean|string|integer|UUID|one of)\b/i);
  });
});
