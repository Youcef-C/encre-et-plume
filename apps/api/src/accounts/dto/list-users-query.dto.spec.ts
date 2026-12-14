import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ListUsersQueryDto } from './list-users-query.dto';

const errs = (page: unknown) => validate(plainToInstance(ListUsersQueryDto, { page }));

describe('ListUsersQueryDto (AD-1)', () => {
  it('accepts a normal page', async () => expect(await errs('3')).toHaveLength(0));
  it('rejects a page large enough to overflow skip', async () => expect(await errs('99999999999999999999')).toHaveLength(1));
});
