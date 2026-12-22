import assert from 'node:assert/strict';
import {test} from 'node:test';

import {findSecrets, redactSecrets} from '../src/secret-scan.ts';

test('finds credentials with a known shape', () => {
  assert.deepEqual(findSecrets('ghp_' + 'a'.repeat(36)), ['GitHub token']);
  assert.deepEqual(findSecrets('AKIAABCDEFGHIJKLMNOP'), ['AWS key']);
  assert.ok(findSecrets('postgres://app:hunter22@db/prod').length);
  assert.ok(findSecrets('API_KEY=abcdef1234567890').length);
  assert.ok(findSecrets('-----BEGIN RSA PRIVATE KEY-----').length);
});

test('leaves ordinary notes alone', () => {
  for (const text of [
    'Tests need `pnpm turbo test --filter desktop`',
    'The token budget is 2k for the memory section',
    'Prefers short commit messages',
    'API lives at https://api.example.com/v1',
  ])
    assert.deepEqual(findSecrets(text), [], text);
});

test('finds values the host already keeps secret', () => {
  assert.deepEqual(findSecrets('use abc12345xyz', ['abc12345xyz']), [
    'a saved credential',
  ]);

  assert.deepEqual(findSecrets('short', ['abc']), []);
});

test('redacts entire PEM private key blocks, including truncated keys, without eating text between keys', () => {
  const key1 = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEA7V5k9zEXAMPLEPRIVATEKEYBODYLINE1234567890abcdef',
    'SECONDLINEOFPRIVATEKEYMATERIAL0987654321zyxwvutsrqponmlkjihgfe==',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n');

  const key2 = [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW',
    '-----END OPENSSH PRIVATE KEY-----',
  ].join('\n');

  const combined = `before\n${key1}\nbetween\n${key2}\nafter`;
  const res = redactSecrets(combined, [], '[REDACTED]');
  assert.equal(res.count, 2);
  assert.equal(res.text, 'before\n[REDACTED]\nbetween\n[REDACTED]\nafter');

  const truncated = [
    '-----BEGIN ENCRYPTED PRIVATE KEY-----',
    'MIIFJDBWBgkqhkiG9w0BBQ0wSTAxBgkqhkiG9w0BBQwwJAQQexamplebody12345',
    'next plain prose line',
  ].join('\n');

  const truncRes = redactSecrets(truncated, [], '[REDACTED]');
  assert.equal(truncRes.count, 1);
  assert.equal(truncRes.text, '[REDACTED]\nnext plain prose line');
});

test('finds and redacts underscore-prefixed and JSON assigned secrets while leaving unrelated names alone', () => {
  const cases: [string, string][] = [
    [
      'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      'AWS_SECRET_ACCESS_KEY=[REDACTED]',
    ],
    ['DB_PASSWORD=supersecretpassword123', 'DB_PASSWORD=[REDACTED]'],
    ['AUTH_TOKEN="my_very_secret_token_value"', 'AUTH_TOKEN="[REDACTED]"'],
    ['N8N_API_KEY=n8n_live_secret_key_12345678', 'N8N_API_KEY=[REDACTED]'],
    [
      '{"client_secret": "client_secret_value_987654"}',
      '{"client_secret": "[REDACTED]"}',
    ],
    ['password="abcdefghijkl,mnopqrst"', 'password="[REDACTED]"'],
    ['password="abc,defghijklmnop"', 'password="[REDACTED]"'],
    ['password="abc}defghijklmnop"', 'password="[REDACTED]"'],
    ['DB_PASSWORD=ab,cd12345678', 'DB_PASSWORD=[REDACTED]'],
    ['DB_PASSWORD=ab}cd12345678', 'DB_PASSWORD=[REDACTED]'],
    [
      'password=abcdefghijkl,token="supersecret12345"',
      'password=[REDACTED],token="[REDACTED]"',
    ],
    ['DB_PASSWORD=$2b$10$abcdefghijklmnop', 'DB_PASSWORD=[REDACTED]'],
    ['DB_PASSWORD=$uperSecret!123', 'DB_PASSWORD=[REDACTED]'],
    ['password="$ecret horse battery"', 'password="[REDACTED]"'],
    ['DB_PASSWORD=$uperSecret,123456', 'DB_PASSWORD=[REDACTED]'],
    ['DB_PASSWORD=$uperSecret;123456', 'DB_PASSWORD=[REDACTED]'],
    ["password='$uperSecret;123456'", "password='[REDACTED]'"],
    [
      'AWS_SECRET_ACCESS_KEY=$AWS_SECRET_ACCESS_KEY,token=supersecret12345',
      'AWS_SECRET_ACCESS_KEY=$AWS_SECRET_ACCESS_KEY,token=[REDACTED]',
    ],
    [
      'password=$DATABASE_PASS;token="supersecret12345"',
      'password=$DATABASE_PASS;token="[REDACTED]"',
    ],
    ['password="correct horse battery staple"', 'password="[REDACTED]"'],
    [
      'https://example.org/?api_key=abcdefghijklmnop',
      'https://example.org/?api_key=[REDACTED]',
    ],
    ['a=b;password=abcdefghijklmnop', 'a=b;password=[REDACTED]'],
    ['-API_KEY=abcdef1234567890', '-API_KEY=[REDACTED]'],
    ['{"accessToken": "abcdefghijklmnop"}', '{"accessToken": "[REDACTED]"}'],
    ['authToken=abcdefghijklmnop', 'authToken=[REDACTED]'],
    ['PRIVATE_KEY=abcdefghijklmnop', 'PRIVATE_KEY=[REDACTED]'],
    ['SIGNING_KEY=abcdefghijklmnop', 'SIGNING_KEY=[REDACTED]'],
    ['AUTH_KEY=abcdefghijklmnop', 'AUTH_KEY=[REDACTED]'],
    ['PASSPHRASE=abcdefghijklmnop', 'PASSPHRASE=[REDACTED]'],
    [
      'MY_APP_PROD_EU_DB_PASSWORD=abcdefghijklmnop',
      'MY_APP_PROD_EU_DB_PASSWORD=[REDACTED]',
    ],
    ['APP__TOKEN=abcdefghijklmnop', 'APP__TOKEN=[REDACTED]'],
    ['password:\n  supersecret12345', 'password:\n  [REDACTED]'],
    ['password:\n  c3VwZXJzZWNyZXQ=', 'password:\n  [REDACTED]'],
    ['password:\n"supersecret12345"', 'password:\n"[REDACTED]"'],
    [
      'password:\n  client_secret: supersecret12345',
      'password:\n  client_secret: [REDACTED]',
    ],
    [
      'password:\n  DB_PASSWORD="supersecret12345"',
      'password:\n  DB_PASSWORD="[REDACTED]"',
    ],
  ];

  for (const [input, expected] of cases) {
    assert.ok(findSecrets(input).includes('assigned secret'), input);
    assert.equal(redactSecrets(input, [], '[REDACTED]').text, expected, input);
  }

  assert.equal(
    redactSecrets('+https://alice:secretpw@example.org', [], '[REDACTED]').text,
    '+[REDACTED]example.org',
  );

  assert.equal(
    redactSecrets('-postgres://u:pass123@db', [], '[REDACTED]').text,
    '-[REDACTED]db',
  );

  assert.equal(
    redactSecrets(
      'password:\nhttps://alice:secretpw@example.org/?token=supersecret12345',
      [],
      '[REDACTED]',
    ).text,
    'password:\n[REDACTED]example.org/?token=[REDACTED]',
  );

  assert.equal(
    redactSecrets(
      'password:\n  saved12345;token=supersecret12345',
      ['saved12345'],
      '[REDACTED]',
    ).text,
    'password:\n  [REDACTED];token=[REDACTED]',
  );

  assert.equal(
    redactSecrets(
      'password:\n  "https://alice:secretpw@example.org/?token=supersecret12345"',
      [],
      '[REDACTED]',
    ).text,
    'password:\n  "[REDACTED]example.org/?token=[REDACTED]"',
  );

  assert.equal(
    redactSecrets(
      'password:\n  "saved12345;token=supersecret12345"',
      ['saved12345'],
      '[REDACTED]',
    ).text,
    'password:\n  "[REDACTED];token=[REDACTED]"',
  );

  for (const benign of [
    'tokenizer=some_long_model_name_here',
    'max_tokens=1000000000000',
    'DB_PASSWORD=short',
    'password_reset_url=https://example.org/reset',
    'TOKEN_LIMIT=computeLimit()',
    'const token_count = computeTokens()',
    'secret_name: my-production-db',
    'const nextToken = lexer.nextToken()',
    'const designToken = theme.colors.primary',
    'sessionKey: buildSessionKey(id)',
    'clientKey = "client:google"',
    'AWS_SECRET_ACCESS_KEY=$AWS_SECRET_ACCESS_KEY',
    'AWS_SECRET_ACCESS_KEY=${AWS_SECRET_ACCESS_KEY}',
    'AWS_SECRET_ACCESS_KEY="$AWS_SECRET_ACCESS_KEY"',
    'AWS_SECRET_ACCESS_KEY=process.env.AWS_SECRET_ACCESS_KEY',
    'const token = process.env.GITHUB_TOKEN;',
    'password=${DB_PASSWORD})',
    'token: process.env.SLACK_TOKEN,\n',
    'password:\n  $DB_PASSWORD',
    'How to rotate a token:\n```typescript',
    'secret:\n  existingSecret: app-config',
    'Reset password:\n\nTroubleshooting steps',
    'Token:\nhttps://example.org/docs',
    'token:\nUnfortunately this failed',
  ]) {
    assert.deepEqual(findSecrets(benign), [], benign);
  }

  const start = performance.now();
  assert.deepEqual(findSecrets('token-'.repeat(10_000)), []);
  assert.ok(
    performance.now() - start < 200,
    'assigned-secret scan should stay linear on long hyphenated text',
  );
});
