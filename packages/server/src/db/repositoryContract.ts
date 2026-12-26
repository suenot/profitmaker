import { defaultWorkspace } from '../services/defaultDashboard';
import { UniqueViolation, type Repositories } from './repositories';

/**
 * Behaviour every Repositories implementation must show, run against SQLite
 * (sqlite.bun.test.ts, bun test) and Postgres (pg.spec.ts, vitest with
 * TEST_DATABASE_URL). bun:test and vitest share these names.
 */
export interface TestApi {
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void> | void) => void;
  expect: (value: unknown) => any;
  beforeAll: (fn: () => Promise<void> | void) => void;
}

export function defineRepositoryContract(t: TestApi, open: () => Promise<Repositories>): void {
  const { describe, it, expect, beforeAll } = t;
  let repos: Repositories;
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const email = (name: string) => `${name}-${stamp}@example.com`;

  beforeAll(async () => {
    repos = await open();
  });

  describe('repositories', () => {
    it('ping', async () => {
      expect(await repos.ping()).toBe(true);
    });

    it('register creates the user, its session and the default workspace', async () => {
      const user = await repos.register(
        { email: email('reg'), passwordHash: 'h', name: 'Reg' },
        { token: `tok-${stamp}`, expiresAt: new Date(Date.now() + 60_000) },
        defaultWorkspace,
      );
      expect(user).toMatchObject({ email: email('reg'), name: 'Reg' });
      expect(await repos.sessions.find([`tok-${stamp}`])).toMatchObject({ id: user.id });
      const [dash] = await repos.dashboards.list(user.id);
      expect(dash).toMatchObject({ title: 'Main Dashboard', isDefault: true });
      expect(dash!.createdAt).toBeInstanceOf(Date);
      expect(dash!.layout).toEqual({ gridSize: { width: 1920, height: 1080 }, snapToGrid: true, gridStep: 10 });
      const widgets = await repos.widgets.list(dash!.id);
      expect(widgets).toHaveLength(6);
      expect(widgets.every((w) => w.isVisible === true && w.isMinimized === false)).toBe(true);
      const [group] = await repos.groups.list(user.id);
      expect(group).toMatchObject({ name: 'Default', tradingPair: 'BTC/USDT' });
      expect(widgets.every((w) => w.groupId === group!.id)).toBe(true);
    });

    it('register is all or nothing and reports a taken email', async () => {
      await repos.register({ email: email('dup'), passwordHash: 'h', name: null }, { token: `d1-${stamp}`, expiresAt: new Date() }, defaultWorkspace);
      let error: unknown;
      try {
        await repos.register({ email: email('dup'), passwordHash: 'h', name: null }, { token: `d2-${stamp}`, expiresAt: new Date() }, defaultWorkspace);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(UniqueViolation);
      expect(await repos.sessions.find([`d2-${stamp}`])).toBeNull();

      let failed = false;
      try {
        await repos.register(
          { email: email('half'), passwordHash: 'h', name: null },
          { token: `h1-${stamp}`, expiresAt: new Date() },
          // The last insert of the seed: a widget with no type breaks NOT NULL.
          { ...defaultWorkspace, widgets: [{ ...defaultWorkspace.widgets[0]!, type: null as unknown as string }] },
        );
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
      expect(await repos.users.findByEmail(email('half'))).toBeNull();
      expect(await repos.sessions.find([`h1-${stamp}`])).toBeNull();
    });

    it('users: create once, bind SSO once', async () => {
      const created = await repos.users.createIfAbsent({ email: email('sso'), passwordHash: 'h', name: 'S' });
      expect(created).toMatchObject({ email: email('sso') });
      expect(await repos.users.createIfAbsent({ email: email('sso'), passwordHash: 'h', name: 'S' })).toBeNull();
      expect(await repos.users.bindSso(created!.id, `sub-${stamp}`)).toMatchObject({ id: created!.id });
      expect(await repos.users.bindSso(created!.id, `other-${stamp}`)).toBeNull();
      expect(await repos.users.findBySsoUserId(`sub-${stamp}`)).toMatchObject({ id: created!.id });
      expect(await repos.users.findByEmail(email('sso'))).toMatchObject({ passwordHash: 'h', ssoUserId: `sub-${stamp}` });
    });

    it('sessions: find by any stored form, delete, sweep expired', async () => {
      const user = await repos.users.createIfAbsent({ email: email('ses'), passwordHash: 'h', name: null });
      await repos.sessions.create(user!.id, `live-${stamp}`, new Date(Date.now() + 60_000));
      await repos.sessions.create(user!.id, `old-${stamp}`, new Date(Date.now() - 60_000));
      expect(await repos.sessions.find(['nope', `live-${stamp}`])).toMatchObject({ id: user!.id });
      await repos.sessions.deleteExpired(new Date());
      expect(await repos.sessions.find([`old-${stamp}`])).toBeNull();
      await repos.sessions.deleteByTokens([`live-${stamp}`]);
      expect(await repos.sessions.find([`live-${stamp}`])).toBeNull();
      expect(await repos.sessions.find([])).toBeNull();
    });

    it('dashboards, widgets and groups are scoped to their owner', async () => {
      const a = await repos.users.createIfAbsent({ email: email('a'), passwordHash: 'h', name: null });
      const b = await repos.users.createIfAbsent({ email: email('b'), passwordHash: 'h', name: null });
      const dash = await repos.dashboards.create({ userId: a!.id, title: 'A', layout: {}, isDefault: false });
      expect(await repos.dashboards.owns(a!.id, dash.id)).toBe(true);
      expect(await repos.dashboards.owns(b!.id, dash.id)).toBe(false);
      expect(await repos.dashboards.get(b!.id, dash.id)).toBeNull();
      expect(await repos.dashboards.update(b!.id, dash.id, { title: 'stolen' })).toBeNull();
      expect(await repos.dashboards.update(a!.id, dash.id, { title: 'A2', description: null })).toMatchObject({ title: 'A2', description: null });

      const w = await repos.widgets.create({
        dashboardId: dash.id, type: 'chart', defaultTitle: 'Chart', position: { x: 1, y: 2, width: 3, height: 4 }, config: { a: [1] },
      });
      expect(w).toMatchObject({ showGroupSelector: true, isVisible: true, isMinimized: false, config: { a: [1] }, userTitle: null });
      expect(await repos.widgets.owns(a!.id, w.id)).toBe(true);
      expect(await repos.widgets.owns(b!.id, w.id)).toBe(false);
      expect(await repos.widgets.update(w.id, { userTitle: 'Mine', isMinimized: true })).toMatchObject({ userTitle: 'Mine', isMinimized: true });
      expect(await repos.widgets.update(w.id, { userTitle: null, groupId: null })).toMatchObject({ userTitle: null, groupId: null });

      const g = await repos.groups.create({ userId: a!.id, name: 'G', color: 'transparent', tradingPair: 'BTC/USDT' });
      expect(await repos.groups.update(b!.id, g.id, { name: 'x' })).toBeNull();
      expect(await repos.groups.update(a!.id, g.id, { tradingPair: null })).toMatchObject({ tradingPair: null });
      await repos.widgets.update(w.id, { groupId: g.id });
      expect(await repos.widgets.leaveGroup(b!.id, g.id)).toEqual([]);
      expect(await repos.widgets.leaveGroup(a!.id, g.id)).toMatchObject([{ id: w.id, groupId: null }]);
      expect(await repos.widgets.leaveGroup(a!.id, g.id)).toEqual([]);
      expect(await repos.groups.delete(a!.id, g.id)).toMatchObject({ id: g.id });
      expect(await repos.groups.list(a!.id)).toEqual([]);

      await repos.widgets.delete(w.id);
      expect(await repos.widgets.get(w.id)).toBeNull();
      expect(await repos.dashboards.delete(a!.id, dash.id)).toMatchObject({ id: dash.id });
    });

    it('batch positions (#95): only owned ids, each its own position, stored as JSON', async () => {
      const a = await repos.users.createIfAbsent({ email: email('pa'), passwordHash: 'h', name: null });
      const b = await repos.users.createIfAbsent({ email: email('pb'), passwordHash: 'h', name: null });
      const da = await repos.dashboards.create({ userId: a!.id, title: 'A', layout: {}, isDefault: false });
      const db_ = await repos.dashboards.create({ userId: b!.id, title: 'B', layout: {}, isDefault: false });
      const pos = { x: 0, y: 0, width: 10, height: 10 };
      const w1 = await repos.widgets.create({ dashboardId: da.id, type: 'chart', defaultTitle: 'C', position: pos, config: {} });
      const w2 = await repos.widgets.create({ dashboardId: da.id, type: 'trades', defaultTitle: 'T', position: pos, config: {} });
      const wb = await repos.widgets.create({ dashboardId: db_.id, type: 'chart', defaultTitle: 'C', position: pos, config: {} });
      const owned = await repos.widgets.ownedIds(a!.id, [w1.id, w2.id, wb.id]);
      expect(owned.sort()).toEqual([w1.id, w2.id].sort());
      const rows = await repos.widgets.setPositions({
        [w1.id]: { x: 5, y: 5, width: 50, height: 50, zIndex: 5 },
        [w2.id]: { x: 2, y: 2, width: 20, height: 20, zIndex: 2 },
      });
      expect(rows.map((r) => r.id).sort()).toEqual([w1.id, w2.id].sort());
      expect((await repos.widgets.get(w1.id))!.position).toEqual({ x: 5, y: 5, width: 50, height: 50, zIndex: 5 });
      expect((await repos.widgets.get(w2.id))!.position).toEqual({ x: 2, y: 2, width: 20, height: 20, zIndex: 2 });
      expect((await repos.widgets.get(wb.id))!.position).toEqual(pos);
      expect(await repos.widgets.setPositions({})).toEqual([]);
    });

    it('settings: put reports created, list, get, delete', async () => {
      const u = await repos.users.createIfAbsent({ email: email('set'), passwordHash: 'h', name: null });
      expect((await repos.settings.put(u!.id, 'theme', 'dark')).created).toBe(true);
      const again = await repos.settings.put(u!.id, 'theme', 'light');
      expect(again).toMatchObject({ created: false, row: { key: 'theme', value: 'light' } });
      await repos.settings.put(u!.id, 'extra', { a: [1, 2] });
      const all = Object.fromEntries((await repos.settings.list(u!.id)).map((s) => [s.key, s.value]));
      expect(all).toEqual({ theme: 'light', extra: { a: [1, 2] } });
      await repos.settings.delete(u!.id, 'extra');
      expect(await repos.settings.get(u!.id, 'extra')).toBeNull();
    });

    it('secrets: one sealed text per user and name', async () => {
      const a = await repos.users.createIfAbsent({ email: email('sec-a'), passwordHash: 'h', name: null });
      const b = await repos.users.createIfAbsent({ email: email('sec-b'), passwordHash: 'h', name: null });
      expect(await repos.secrets.get(a!.id, 'svc')).toBeNull();
      await repos.secrets.put(a!.id, 'svc', 'sealed-1');
      await repos.secrets.put(a!.id, 'svc', 'sealed-2');
      await repos.secrets.put(b!.id, 'svc', 'sealed-b');
      expect(await repos.secrets.get(a!.id, 'svc')).toBe('sealed-2');
      expect(await repos.secrets.get(a!.id, 'other')).toBeNull();
      await repos.secrets.delete(a!.id, 'svc');
      expect(await repos.secrets.get(a!.id, 'svc')).toBeNull();
      expect(await repos.secrets.get(b!.id, 'svc')).toBe('sealed-b');
    });

    it('credentials: rows of their owner, written only while unchanged', async () => {
      const a = await repos.users.createIfAbsent({ email: email('cred-a'), passwordHash: 'h', name: null });
      const b = await repos.users.createIfAbsent({ email: email('cred-b'), passwordHash: 'h', name: null });
      const row = (id: string, userId: string, at: number) => ({
        id,
        userId,
        exchange: 'binance',
        label: null,
        readOnly: true,
        sealed: `sealed-${id}`,
        keyId: `k1-${stamp}`,
        createdAtUs: at,
        updatedAtUs: at,
      });
      const [first, second, foreign] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      const at = 1_766_400_000_000_123;
      await repos.credentials.insert(row(second, a!.id, at + 1));
      expect(await repos.credentials.insert(row(first, a!.id, at))).toEqual(row(first, a!.id, at));
      await repos.credentials.insert(row(foreign, b!.id, at));
      expect((await repos.credentials.list(a!.id)).map((r) => r.id)).toEqual([first, second]);
      expect(await repos.credentials.get(a!.id, foreign)).toBeNull();
      expect(await repos.credentials.delete(a!.id, foreign)).toBe(false);

      expect(await repos.credentials.update(a!.id, first, 'something else', { label: 'x' })).toBeNull();
      expect(await repos.credentials.update(b!.id, first, `sealed-${first}`, { label: 'x' })).toBeNull();
      expect(await repos.credentials.update(a!.id, first, `sealed-${first}`, { sealed: 'new', keyId: `k2-${stamp}`, readOnly: false })).toMatchObject({
        sealed: 'new',
        readOnly: false,
        label: null,
      });
      const others = (await repos.credentials.sealedWithOther(`k2-${stamp}`)).map((r) => r.id);
      expect(others).toContain(second);
      expect(others).toContain(foreign);
      expect(others).not.toContain(first);
      expect(await repos.credentials.delete(a!.id, first)).toBe(true);
      expect(await repos.credentials.get(a!.id, first)).toBeNull();
    });
  });
  describe('conditional orders', () => {
    it('keeps orders, fires each once, cancels a group but the one that fired', async () => {
      const user = await repos.register({ email: email('cond'), passwordHash: 'h', name: null }, { token: `cond-${stamp}`, expiresAt: new Date(Date.now() + 60_000) }, defaultWorkspace);
      const base = {
        userId: user.id,
        ssoUserId: `sso-${stamp}`,
        accountId: 'acc-1',
        exchange: 'binance',
        market: 'spot',
        symbol: 'BTC/USDT',
        side: 'sell',
        amount: 0.5,
        when: 'below',
        triggerPrice: 90,
        trailPercent: null,
        trailAmount: null,
        peakPrice: null,
        orderType: 'market',
        limitPrice: null,
        reduceOnly: true,
        ocoGroup: `g-${stamp}`,
      };
      const sl = await repos.conditional.create({ ...base, kind: 'stop_loss' });
      const tp = await repos.conditional.create({ ...base, kind: 'take_profit', when: 'above', triggerPrice: 110 });
      expect(sl).toMatchObject({ status: 'active', reduceOnly: true, amount: 0.5, firedAt: null });
      expect(sl.createdAt).toBeInstanceOf(Date);
      expect(await repos.conditional.countActive(user.id)).toBe(2);
      expect(sl).toMatchObject({ steps: null, entryPrice: null, leverage: null });
      const steps = [{ after_us: 0, percent: 10 }, { after_us: 30_000_000, percent: 0.5 }];
      const timed = await repos.conditional.create({ ...base, ocoGroup: null, kind: 'stop_loss', steps, entryPrice: 100, leverage: 7 });
      expect((await repos.conditional.listActive()).find((r) => r.id === timed.id)).toMatchObject({ steps, entryPrice: 100, triggerPrice: 90, leverage: 7 });
      expect(await repos.conditional.update(timed.id, { triggerPrice: 99.5 })).toMatchObject({ triggerPrice: 99.5, steps });
      await repos.conditional.cancel(user.id, timed.id);
      const activeIds = (await repos.conditional.listActive()).map((r) => r.id);
      expect([sl.id, tp.id].every((id) => activeIds.includes(id))).toBe(true);

      const claimed = await repos.conditional.claim(tp.id);
      expect(claimed).toMatchObject({ id: tp.id, status: 'triggered' });
      expect(claimed!.firedAt).toBeInstanceOf(Date);
      expect(await repos.conditional.claim(tp.id)).toBeNull();
      expect(await repos.conditional.update(tp.id, { status: 'placed', orderId: 'ex-1' })).toMatchObject({ status: 'placed', orderId: 'ex-1' });

      const canceled = await repos.conditional.cancelGroup(user.id, base.ocoGroup, tp.id);
      expect(canceled.map((r) => [r.id, r.status])).toEqual([[sl.id, 'canceled']]);
      expect(await repos.conditional.cancel(user.id, sl.id)).toBeNull();
      expect(await repos.conditional.countActive(user.id)).toBe(0);
      expect((await repos.conditional.list(user.id, false)).length).toBe(0);
      expect((await repos.conditional.list(user.id, true)).map((r) => r.status).sort()).toEqual(['canceled', 'canceled', 'placed']);

      // One of a group at a time: the other one may fire only after the first has failed.
      const group = { ...base, ocoGroup: `g2-${stamp}` };
      const first = await repos.conditional.create({ ...group, kind: 'stop_loss' });
      const second = await repos.conditional.create({ ...group, kind: 'take_profit', when: 'above', triggerPrice: 110 });
      const alone = await repos.conditional.create({ ...base, ocoGroup: null, kind: 'stop_loss' });
      expect(await repos.conditional.claim(first.id)).toMatchObject({ status: 'triggered' });
      expect(await repos.conditional.claim(second.id)).toBeNull();
      expect(await repos.conditional.get(second.id)).toMatchObject({ status: 'active' });
      expect(await repos.conditional.claim(alone.id)).toMatchObject({ status: 'triggered' });
      const triggered = (await repos.conditional.listTriggered()).filter((r) => r.userId === user.id);
      expect(triggered.map((r) => r.id).sort()).toEqual([first.id, alone.id].sort());
      expect(await repos.conditional.settle(first.id, { status: 'failed', message: 'not found' })).toMatchObject({ status: 'failed', message: 'not found' });
      expect(await repos.conditional.settle(first.id, { status: 'placed' })).toBeNull();
      expect(await repos.conditional.claim(second.id)).toMatchObject({ status: 'triggered' });
      expect(await repos.conditional.get('00000000-0000-4000-8000-000000000000')).toBeNull();
    });

    it('finds the ended orders whose grant is still to be revoked', async () => {
      const user = await repos.register({ email: email('grant'), passwordHash: 'h', name: null }, { token: `grant-${stamp}`, expiresAt: new Date(Date.now() + 60_000) }, defaultWorkspace);
      const nowUs = Date.now() * 1000;
      const order = (grantId: string | null, grantUntilUs: number | null) =>
        repos.conditional.create({ userId: user.id, ssoUserId: `sso-${stamp}`, accountId: 'acc-1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 1, kind: 'stop_loss', when: 'below', triggerPrice: 90, orderType: 'market', reduceOnly: false, grantId, grantUntilUs });
      const waiting = await order('g-waiting', nowUs + 60_000_000);
      const canceled = await order('g-canceled', nowUs + 7_776_000_000_000);
      const over = await order('g-over', nowUs - 1);
      const plain = await order(null, null);
      const firing = await order('g-firing', nowUs + 60_000_000);
      for (const o of [canceled, over, plain]) await repos.conditional.cancel(user.id, o.id);
      await repos.conditional.claim(firing.id);
      expect(canceled).toMatchObject({ grantId: 'g-canceled', grantUntilUs: nowUs + 7_776_000_000_000 });

      const spent = async (at: number) => (await repos.conditional.listSpentGrants(at)).filter((r) => r.userId === user.id).map((r) => r.grantId).sort();
      expect(await spent(nowUs)).toEqual(['g-canceled']);
      await repos.conditional.forgetGrant(canceled.id);
      expect(await spent(nowUs)).toEqual([]);
      expect((await repos.conditional.list(user.id, true)).find((r) => r.id === canceled.id)).toMatchObject({ grantId: null, status: 'canceled' });

      // Claimed, and not settled: the server went down while it was placing the order, and the grant is needed to look for it.
      const long = await order('g-stuck', nowUs + 7_776_000_000_000);
      await repos.conditional.claim(long.id);
      expect(await spent(nowUs + 660_000_000)).toEqual([]);
      await repos.conditional.update(long.id, { status: 'failed', message: 'not found' });
      expect(await spent(nowUs + 660_000_000)).toEqual(['g-stuck']);
      expect((await repos.conditional.listActive()).map((r) => r.id)).toContain(waiting.id);
    });
  });

}
