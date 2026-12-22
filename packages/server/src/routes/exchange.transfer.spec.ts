import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Transfer routes (#49). The provider is faked: nothing here can reach an
 * exchange. Asserted: the public wallet list, the balance read, and that
 * /transfer refuses bad requests before the provider's transfer() is called.
 */

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getSsoContextFromRequest: async () => null,
  getBearerToken: () => null,
  getUserFromRequest: async () => null,
}));

let instance: Record<string, unknown> = {};
let lastConfig: Record<string, unknown> | undefined;
vi.mock('../providers', () => ({
  providerRegistry: {
    resolve: async (config: Record<string, unknown>) => {
      lastConfig = config;
      return { providerId: 'ccxt', instance };
    },
  },
}));

const { exchangeRoutes } = await import('./exchange');

async function post(path: string, body: unknown) {
  const res = await exchangeRoutes.handle(
    new Request(`http://localhost/api/exchange/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, json: await res.json().catch(() => null) };
}

const wallets = {
  supported: true,
  accounts: [
    { id: 'spot', label: 'Spot' },
    { id: 'funding', label: 'Funding' },
  ],
};
const creds = { exchangeId: 'binance', apiKey: 'k', secret: 's' };
const transferBody = { config: creds, code: 'usdt', amount: 25, fromAccount: 'spot', toAccount: 'funding' };

let transfer: ReturnType<typeof vi.fn>;
beforeEach(() => {
  transfer = vi.fn(async (req: { code: string; amount: number; fromAccount: string; toAccount: string }) => ({ id: 'T1', status: 'ok', ...req }));
  instance = {
    transferAccounts: async () => wallets,
    trading: {
      transfer,
      fetchTransferBalances: vi.fn(async () => ({ USDT: 100 })),
    },
  };
  lastConfig = undefined;
});

describe('/transferAccounts', () => {
  it('lists the wallets without keys', async () => {
    const { status, json } = await post('transferAccounts', { config: { exchangeId: 'binance' } });
    expect(status).toBe(200);
    expect(json).toEqual({ success: true, provider: 'ccxt', data: wallets });
  });

  it('answers 501 for a provider without transfers', async () => {
    instance = {};
    const { status } = await post('transferAccounts', { config: { exchangeId: 'binance' } });
    expect(status).toBe(501);
  });
});

describe('/transferBalances', () => {
  it('reads one wallet', async () => {
    const { status, json } = await post('transferBalances', { config: creds, account: 'spot' });
    expect(status).toBe(200);
    expect(json.data).toEqual({ USDT: 100 });
    expect((instance.trading as any).fetchTransferBalances).toHaveBeenCalledWith('spot');
    expect(lastConfig).toMatchObject({ exchangeId: 'binance', apiKey: 'k', secret: 's' });
  });

  it('needs credentials', async () => {
    const { status, json } = await post('transferBalances', { config: { exchangeId: 'binance' }, account: 'spot' });
    expect(status).toBe(400);
    expect(json.error).toBe('API credentials required for this operation');
  });
});

describe('/transfer', () => {
  it('moves funds with the currency upper-cased', async () => {
    const { status, json } = await post('transfer', transferBody);
    expect(status).toBe(200);
    expect(transfer).toHaveBeenCalledWith({ code: 'USDT', amount: 25, fromAccount: 'spot', toAccount: 'funding' });
    expect(json.data).toMatchObject({ id: 'T1', status: 'ok' });
  });

  it('refuses without credentials and never calls the exchange', async () => {
    const { status } = await post('transfer', { ...transferBody, config: { exchangeId: 'binance' } });
    expect(status).toBe(400);
    expect(transfer).not.toHaveBeenCalled();
  });

  it.each([
    [{ amount: 0 }, 'Amount must be greater than zero'],
    [{ amount: -5 }, 'Amount must be greater than zero'],
    [{ toAccount: 'spot' }, 'Source and target accounts must differ'],
    [{ fromAccount: 'option' }, 'Unknown account: option'],
  ])('refuses %o', async (patch, message) => {
    const { status, json } = await post('transfer', { ...transferBody, ...patch });
    expect(status).toBe(400);
    expect(json.error).toBe(message);
    expect(transfer).not.toHaveBeenCalled();
  });

  it('answers 501 when the provider cannot transfer', async () => {
    instance = { transferAccounts: async () => wallets, trading: {} };
    const { status } = await post('transfer', transferBody);
    expect(status).toBe(501);
  });
});
