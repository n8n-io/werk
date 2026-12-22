import {createHash, randomBytes} from 'node:crypto';

import type {Sql} from '@n8n-werk/host';

/** Someone with data on this server. The id is ours, not the sign-in provider's, so leaving a provider rewrites nothing. */
export interface Account {
  id: string;
  email: string;
  name: string;
  createdAt: number;
}

/** One signed-in device. Its token is only ever kept as a hash. */
export interface Session {
  id: string;
  accountId: string;
  device: string;
  createdAt: number;
  lastSeenAt: number;
}

/** What a sign-in provider vouched for. */
export interface Login {
  issuer: string;
  subject: string;
  email: string;
  name: string;
}

const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

const SCHEMA = `
create table if not exists accounts (
  id text primary key,
  email text not null,
  name text not null,
  created_at bigint not null
);
create table if not exists logins (
  issuer text not null,
  subject text not null,
  account_id text not null references accounts(id) on delete cascade,
  email text not null,
  primary key (issuer, subject)
);
create table if not exists sessions (
  id text primary key,
  account_id text not null references accounts(id) on delete cascade,
  token_hash text not null unique,
  device text not null,
  created_at bigint not null,
  last_seen_at bigint not null
);
create index if not exists sessions_account on sessions(account_id);
`;

interface AccountRow {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

interface SessionRow {
  id: string;
  account_id: string;
  device: string;
  created_at: string;
  last_seen_at: string;
}

const account = (r: AccountRow): Account => ({
  id: r.id,
  email: r.email,
  name: r.name,
  createdAt: Number(r.created_at),
});

const session = (r: SessionRow): Session => ({
  id: r.id,
  accountId: r.account_id,
  device: r.device,
  createdAt: Number(r.created_at),
  lastSeenAt: Number(r.last_seen_at),
});

/**
 * Who has an account, how they sign in, and which devices are signed in. Kept in Postgres apart from any account's
 * own data. The first sign-in with a login creates its account: there's no sign-up step.
 */
export class AccountDirectory {
  private constructor(
    private readonly sql: Sql,
    private readonly now: () => number = Date.now,
  ) {}

  static async open(
    sql: Sql,
    now: () => number = Date.now,
  ): Promise<AccountDirectory> {
    await sql.exec(SCHEMA);

    return new AccountDirectory(sql, now);
  }

  /** The account a login belongs to, made on its first sign-in; name and email follow the provider's latest. */
  async signIn(login: Login): Promise<Account> {
    return this.sql.transaction(async tx => {
      const known = (
        await tx.query<{account_id: string}>(
          'select account_id from logins where issuer = $1 and subject = $2',
          [login.issuer, login.subject],
        )
      )[0];

      if (known) {
        await tx.query(
          'update accounts set email = $2, name = $3 where id = $1',
          [known.account_id, login.email, login.name],
        );

        await tx.query(
          'update logins set email = $3 where issuer = $1 and subject = $2',
          [login.issuer, login.subject, login.email],
        );

        const row = (
          await tx.query<AccountRow>(
            'select id, email, name, created_at::text from accounts where id = $1',
            [known.account_id],
          )
        )[0]!;

        return account(row);
      }

      const id = randomBytes(8).toString('hex');
      await tx.query(
        'insert into accounts (id, email, name, created_at) values ($1, $2, $3, $4)',
        [id, login.email, login.name, this.now()],
      );

      await tx.query(
        'insert into logins (issuer, subject, account_id, email) values ($1, $2, $3, $4)',
        [login.issuer, login.subject, id, login.email],
      );

      const row = (
        await tx.query<AccountRow>(
          'select id, email, name, created_at::text from accounts where id = $1',
          [id],
        )
      )[0]!;

      return account(row);
    });
  }

  async account(id: string): Promise<Account | undefined> {
    const row = (
      await this.sql.query<AccountRow>(
        'select id, email, name, created_at::text from accounts where id = $1',
        [id],
      )
    )[0];

    return row && account(row);
  }

  /** A new session for a device, and the token that proves it (shown once). */
  async newSession(
    accountId: string,
    device: string,
  ): Promise<{session: Session; token: string}> {
    const token = randomBytes(32).toString('base64url');
    const id = randomBytes(8).toString('hex');
    const at = this.now();
    await this.sql.query(
      `insert into sessions (id, account_id, token_hash, device, created_at, last_seen_at)
       values ($1, $2, $3, $4, $5, $5)`,
      [id, accountId, hash(token), device.trim().slice(0, 80) || 'Device', at],
    );

    return {
      session: {
        id,
        accountId,
        device: device.trim().slice(0, 80) || 'Device',
        createdAt: at,
        lastSeenAt: at,
      },
      token,
    };
  }

  /** Short-lived cache of authenticated sessions keyed by token hash so bursts of RPCs don't hit Postgres each time. */
  private readonly authCache = new Map<
    string,
    {session: Session; expiresAt: number}
  >();

  /** The session a token belongs to, noting it was seen (at most once a minute); undefined when unknown or ended. */
  async authenticate(token: string | undefined): Promise<Session | undefined> {
    if (!token) return undefined;
    const tokenHash = hash(token);
    const now = this.now();
    const cached = this.authCache.get(tokenHash);

    if (
      cached &&
      cached.expiresAt > now &&
      now - cached.session.lastSeenAt <= 60_000
    ) {
      return {...cached.session};
    }

    const row = (
      await this.sql.query<SessionRow>(
        `select id, account_id, device, created_at::text, last_seen_at::text from sessions where token_hash = $1`,
        [tokenHash],
      )
    )[0];

    if (!row) {
      this.authCache.delete(tokenHash);

      return undefined;
    }

    const found = session(row);

    if (now - found.lastSeenAt > 60_000) {
      found.lastSeenAt = now;
      await this.sql.query(
        'update sessions set last_seen_at = $2 where id = $1',
        [found.id, found.lastSeenAt],
      );
    }

    this.authCache.set(tokenHash, {
      session: {...found},
      expiresAt: now + 5_000,
    });

    return found;
  }

  async sessions(accountId: string): Promise<Session[]> {
    return (
      await this.sql.query<SessionRow>(
        `select id, account_id, device, created_at::text, last_seen_at::text
         from sessions where account_id = $1 order by created_at`,
        [accountId],
      )
    ).map(session);
  }

  /** Signs a device out; only the account's own sessions can be ended. */
  async endSession(accountId: string, id: string): Promise<boolean> {
    for (const [k, v] of this.authCache) {
      if (v.session.id === id) this.authCache.delete(k);
    }

    return (
      (
        await this.sql.query(
          'delete from sessions where id = $1 and account_id = $2 returning id',
          [id, accountId],
        )
      ).length > 0
    );
  }
}
