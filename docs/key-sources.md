# Key sources: where exchange keys are kept

The terminal never keeps exchange keys itself. They live in a **key source**, and the server asks that source for them each time it signs a request to an exchange. A server can have several sources at once; the accounts of all of them are in one list, and each shows where its keys are.

| Source | Where the keys are | Whose accounts | Add from the terminal | Works on |
|---|---|---|---|---|
| [`db`](#db) | the database of the server, encrypted | users of this server | yes | any server with `KEYS_MASTER_KEY` |
| [`env`](#env) | the settings of the server or a file next to them | the user the operator names | no | any server |
| [`keychain`](#keychain) | the keychain of the computer | the owner of a local install | yes | a local install |
| [`keybook`](#keybook) | the [KeyBook](https://keybook.marketmaker.cc) vault; it asks before it gives a key | the owner of a local install | no, in KeyBook | a local install with KeyBook on macOS |
| [`auth`](#auth) | the MarketMaker account | whoever signs in with it | yes | servers with MarketMaker sign-in |

A source is on as soon as it has what it needs. To allow only some of them, name them in `KEY_SOURCES`:

```bash
KEY_SOURCES=db,env
```

A name the server does not know, or a source that lacks its settings, stops the start with a message that says what is missing.

The rules are the same for every source:

- Keys go one way, from the source to the exchange. They are never sent back to a page, and never appear in a log, an error text, an answer to an agent or a module.
- An account that is read only does not trade. The server checks this, not the page.
- The server keeps the keys of an account in memory for up to 60 seconds after a use, and drops them when the account is changed or removed. Keys from its settings (`env`) stay in memory while it runs, and keys from [`keybook`](#keybook) for a working session, so that KeyBook does not ask all the time.
- Each use leaves a line in the log of the server, see [Audit](#audit).

The threat model of each source is in [security.md](security.md#key-sources).

## A self-hosted server, step by step

Without MarketMaker sign-in people sign in with an email and a password that exist only on your server.

1. Set the key that protects the saved accounts, and open sign-up for a moment:

   ```bash
   KEYS_MASTER_KEY=<output of: openssl rand -hex 32>
   ALLOW_REGISTRATION=true
   ```

2. Start the server, open the terminal, choose **Sign in**, then **Create an account**.
3. Remove `ALLOW_REGISTRATION` and restart. Everyone with an account on the server has full access to it, so leave sign-up closed on a server the internet can reach.
4. In the terminal press **Exchange accounts** next to your name, then **Add account**. With more than one place for the keys the form asks which.

Such a user trades with their own accounts. The `API_TOKEN` of the server does not: it reads the market and changes the layout, and an agent with it proposes orders that a person confirms.

Serve the terminal over https. The page refuses to send keys over plain http, except to the same computer or to its own address.

## db

Accounts are rows of the table `exchange_credentials`. The keys of an account are encrypted with `KEYS_MASTER_KEY` (AES-256-GCM). The user, the exchange and whether the account is read only are bound to them, so a row that was edited or copied to another user does not open. A user can keep up to 100 accounts.

| Variable | What it does |
|---|---|
| `KEYS_MASTER_KEY` | 32 random bytes in hex or base64: `openssl rand -hex 32`. Turns the source on. |
| `KEYS_MASTER_KEY_PREVIOUS` | The key before it, only while the accounts move to the new one. |

Keep a copy of `KEYS_MASTER_KEY` apart from the backups of the database. If it is lost, the saved keys cannot be read, and people enter them again.

**To change the master key:**

1. Put the current value into `KEYS_MASTER_KEY_PREVIOUS` and a new one into `KEYS_MASTER_KEY`, then restart. The server opens accounts saved with either.
2. Encrypt every account with the new key:

   ```bash
   bun run --cwd packages/server keys:rotate
   # in Docker
   docker compose exec profitmaker bun run --cwd packages/server keys:rotate
   # the server in Rust
   profitmaker-server keys:rotate
   ```

3. When it says so, remove `KEYS_MASTER_KEY_PREVIOUS` and restart.

The command can be run again at any time. If it reports accounts it could not open, they were saved with some other key: set that one as `KEYS_MASTER_KEY_PREVIOUS` and repeat.

## env

For servers that are set up from files: bots, CI, a machine of your own. The accounts are read once at the start. The terminal lists them and cannot change them.

**In a file** (the better choice for more than one account):

```json
{
  "accounts": [
    {
      "label": "binance main",
      "exchange": "binance",
      "owner": "me@example.com",
      "api_key": "...",
      "secret": "...",
      "read_only": false
    }
  ]
}
```

```bash
chmod 600 accounts.json
EXCHANGE_ACCOUNTS_FILE=/path/to/accounts.json
```

The server refuses a file that other users of the computer can read.

**In variables**, one group for each account. The part in the middle is its name, in capitals:

```bash
EXCHANGE__BINANCE_MAIN__EXCHANGE=binance
EXCHANGE__BINANCE_MAIN__API_KEY=...
EXCHANGE__BINANCE_MAIN__SECRET=...
EXCHANGE__BINANCE_MAIN__READ_ONLY=false
EXCHANGE_ACCOUNTS_OWNER=me@example.com
```

| Field in the file | Variable | |
|---|---|---|
| `label` | `<LABEL>` in the name | Required and unique. The id of the account is made of it (`env:binance-main`), so a new label makes a new account for layouts and orders that point to it. |
| `exchange` | `__EXCHANGE` | Required: the [ccxt](https://github.com/ccxt/ccxt) id, for example `binance`. |
| `api_key`, `secret` | `__API_KEY`, `__SECRET` | Required. |
| `password` | `__PASSWORD` | The passphrase, on exchanges that have one. |
| `sub_account` | `__SUB_ACCOUNT` | The sub-account name, on exchanges whose orders and transfers need one (CEX.IO). |
| `owner` | `__OWNER` | The email of the user who has this account. Without it, `EXCHANGE_ACCOUNTS_OWNER`. A local install needs neither: its accounts belong to its owner. |
| `read_only` | `__READ_ONLY` | `true` unless you say `false`: an account trades only when you allow it. |

The owner must have an account on the server before the start. On a new server, first start it without these settings and create the account (steps above), then add them and restart. The same goes for an owner who begins to sign in through MarketMaker later: restart the server after their first sign-in.

Anything wrong in the settings stops the start. The message names the account and the field, never a value.

## keychain

On a [local install](../README.md#run-it-on-your-mac) keys go to the keychain of the computer: Keychain on macOS, Secret Service (libsecret) on Linux, Credential Manager on Windows. Nothing needs to be set. Details: [security.md](security.md#local-mode-3580).

## keybook

[KeyBook](https://keybook.marketmaker.cc) is a password manager whose vault opens with your fingerprint. With this source your exchange keys stay in it. The server of a [local install](../README.md#run-it-on-your-mac) asks KeyBook for them, and KeyBook asks you: Touch ID, with the name of the account and what the keys are for.

1. In KeyBook, make an entry for each account:

   | In the entry | What goes there |
   |---|---|
   | Folder | `profitmaker/<exchange>`, where the exchange is its [ccxt](https://github.com/ccxt/ccxt) id: `profitmaker/binance`. For an account that must not trade, `profitmaker/<exchange>/read-only`. |
   | Name | The name of the account in the terminal |
   | User name | The API key |
   | Password | The secret of the API key |
   | Notes | `passphrase: ...` on a line of its own, on exchanges that have one (OKX, KuCoin, Bitget); `sub-account: ...` on exchanges whose orders and transfers need one (CEX.IO) |

2. Name the first part of the folder in the settings of the server, `~/.profitmaker/state/env`. This also turns the source on:

   ```bash
   KEYBOOK_FOLDER=profitmaker
   ```

3. Restart the server with `profitmaker down` and `profitmaker up`, and open the terminal. The accounts are in the list. To change one, change its entry in KeyBook.

| Variable | What it does |
|---|---|
| `KEYBOOK_FOLDER` | The folder of KeyBook with exchange accounts. Turns the source on. The server never asks for the secret of an entry outside it. |
| `KEYBOOK_BIN` | The full path of the `keybook` program. Without it the server looks in `PATH` and in the installed app. |

**When KeyBook asks.** Once before the terminal first reads balances and orders of an account, and once more before the first order on it. Exchanges with a passphrase take one question more each time. After that the server keeps the keys in memory until nobody has used them for 15 minutes, and for 8 hours at most. If you say no, reads do not ask again for 5 minutes, while a new order asks at once. After three refusals in a row KeyBook itself does not ask anybody for 5 minutes. If KeyBook itself is locked with a password, it opens its own window first. In the protection modes `auto` and `custom` KeyBook may remember a yes and not ask again ([how often it asks](https://github.com/suenot/keybook-core#how-often-it-asks)).

**When a change in KeyBook shows.** The server reads the list of entries again when the terminal loads or the accounts panel opens. A deleted entry, or one with another API key, stops working from then on. To take the keys from a running server at once, restart it.

**What does not work with these accounts.** The server keeps no take profit, stop loss, trailing stop or trigger order for them: such an order fires when nobody may be there to confirm the keys. Protection that the exchange itself keeps works as usual, and the order form uses it for these accounts by itself.

## auth

People who sign in with a MarketMaker account keep their exchange accounts there. They see them on every server with this sign-in, and can share one with another user, to read or to trade. The name of a sub-account is kept there too, on exchanges whose orders and transfers need one (CEX.IO). The server needs `AUTH_INTERNAL_SECRET`, or `EXCHANGE_KEYS_URL` with `EXCHANGE_KEYS_SECRET` ([configuration.md](configuration.md#single-sign-on-marketmaker-accounts)).

## Sandbox keys

In every source, a key that starts with `mk_live_` is a key of the [trading sandbox](https://sandbox.marketmaker.cc), never of an exchange. A Binance, Bybit or OKX account with it trades on the sandbox (the key is also the secret, and the passphrase of OKX). On any other exchange it is refused and nothing is sent. The server marks such accounts with `sandbox: true` in the account list without sending any key material to the client.

## Audit

Each time the server takes the keys of an account it writes one JSON line to its log:

```json
{"event":"keys.resolve","source":"db","account_id":"db:5f0c...","want":"trade","caller":"local:8a1e...","ok":true,"ts_us":1797940800000000}
```

`want` is `read` or `trade`, `caller` is the user, and `agent: true` marks an agent session. A refusal has `ok: false` and a `code`. `standing: true` marks keys taken on the permission of a [conditional order](conditional-orders.md#orders-that-fire-without-the-sign-in), with no sign-in of the owner, and the event `keys.grant` is written when such a permission is asked for. Every use for trading is written. Reads, which an open terminal makes every few seconds, are written at most once a minute for each account and user.

## Your own source

A source for HashiCorp Vault, 1Password or a cloud secret manager is a small file in the server. It runs inside the server and sees keys, so it is part of the server's code, not a module: [modules](modules.md) never get keys.

1. Write `packages/server/src/keys/<id>Source.ts` with an object of the type `KeySource` (`keys/types.ts`). `accepts`, `writable`, `list` and `resolve` are required. Add `create`, `update` and `remove` if the terminal may change accounts there, and `attended: true` if a person confirms each release of the keys: the server then keeps no orders for its accounts that would fire later.
2. Add it to `all` in `startKeySources` (`keys/registry.ts`), and say in `missing` what it needs when its settings are absent.
3. Add it to the test that looks for keys in errors and logs (`keys/registry.spec.ts`).

Keys in your own Cloudflare account were studied and not built: [what we measured](cloudflare.md#keys-in-your-own-cloudflare-account).

This one reads accounts from a Vault KV v2 folder that belongs to one user:

```ts
import { asTsUs, type ExchangeAccount } from '@profitmaker/types/contract';
import { KeyCache } from './keyCache';
import { exchangeId, keyPair, onlyOf } from './shape';
import { KeyError, type KeySource } from './types';

interface VaultSettings {
  /** For example https://vault.internal:8200/v1/secret */
  url: string;
  token: string;
  /** The user of this server the accounts belong to. */
  userId: string;
}

export function createVaultSource({ url, token, userId }: VaultSettings): KeySource {
  const cache = new KeyCache();

  const ask = async (path: string, method = 'GET'): Promise<any> => {
    const res = await fetch(`${url}/${path}`, { method, headers: { 'X-Vault-Token': token }, signal: AbortSignal.timeout(5_000) }).catch(() => null);
    if (res?.status === 404) throw new KeyError('NOT_FOUND', 'no such account');
    // Say what failed in your own words: the answer of the other side may repeat a key.
    if (!res?.ok) throw new KeyError('UPSTREAM_UNAVAILABLE', 'Vault did not answer');
    return ((await res.json()) as { data: unknown }).data;
  };
  /** What Vault says about an account: no keys here. */
  const about = async (name: string): Promise<ExchangeAccount> => {
    const { created_time, custom_metadata } = await ask(`metadata/exchanges/${encodeURIComponent(name)}`);
    return {
      id: `vault:${name}`,
      exchange: exchangeId(custom_metadata.exchange),
      label: name,
      read_only: custom_metadata.read_only !== 'false',
      access_level: null,
      shared: false,
      source: 'vault',
      created_ts_us: asTsUs(Date.parse(created_time) * 1000),
    };
  };

  return {
    id: 'vault',
    label: 'Vault',
    accepts: (owner) => owner.kind === 'local' && owner.userId === userId,
    writable: () => false,
    list: async () => {
      const { keys } = (await ask('metadata/exchanges', 'LIST')) as { keys: string[] };
      return Promise.all(keys.map(about));
    },
    // The registry has checked accepts(). The exchange of the account, and whether it may trade, are for the source to check.
    resolve: async (_owner, name, want, exchange) => {
      const account = await about(name);
      onlyOf(account.exchange, exchange);
      if (want === 'trade' && account.read_only) throw new KeyError('FORBIDDEN', 'this account can only read');
      return cache.get(name, async () => {
        const { data } = await ask(`data/exchanges/${encodeURIComponent(name)}`);
        return keyPair({ apiKey: data.api_key, secret: data.secret, password: data.password });
      });
    },
    forget: (name) => cache.forget(name),
  };
}
```

What a source must do:

- Refuse `trade` on a read-only account with `FORBIDDEN`, and an id that is not the owner's with `NOT_FOUND`.
- Refuse a request for another exchange than the account's with `onlyOf` (`BAD_REQUEST`), before it opens or asks for the keys: they must never sign a request to an exchange they are not for.
- Throw only `KeyError` with a text of its own. Never pass on an answer or an error of the service behind it.
- Write nothing to the log. The registry writes the audit.
