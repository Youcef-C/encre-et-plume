import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException } from '@nestjs/common';
import { signAppealToken, verifyAppealToken } from './appeal-token';

const jwt = new JwtService({ secret: 'dev-secret-change-in-prod' });

describe('appeal token (AD-13)', () => {
  it('round-trips the sanction id', () => {
    expect(verifyAppealToken(jwt, signAppealToken(jwt, 's1'))).toBe('s1');
  });
  it('a session JWT never passes as an appeal token (different secret)', () => {
    expect(() => verifyAppealToken(jwt, jwt.sign({ sub: 'a1', sid: 's1' }))).toThrow(UnauthorizedException);
  });
  it('an appeal token never passes as a session token', () => {
    expect(() => jwt.verify(signAppealToken(jwt, 's1'))).toThrow();
  });
  it('a tampered or expired token is refused', () => {
    expect(() => verifyAppealToken(jwt, 'garbage')).toThrow(UnauthorizedException);
    const expired = jwt.sign({ sid: 's1' }, { secret: 'dev-secret-change-in-prod:appeal', expiresIn: -10 });
    expect(() => verifyAppealToken(jwt, expired)).toThrow(UnauthorizedException);
  });
});
