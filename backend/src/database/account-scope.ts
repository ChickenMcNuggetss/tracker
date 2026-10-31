/** Only an authentication guard may create this from a verified server session. */
export class AccountScope {
  private constructor(readonly userId: string) {}

  static fromAuthenticatedSession(userId: string): AccountScope {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      throw new Error('Invalid trusted principal');
    }
    return new AccountScope(userId);
  }
}
