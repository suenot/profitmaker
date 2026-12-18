// Bun.secrets round trip with a dummy value in the OS credential store, then delete it.
const service = 'cc.marketmaker.profitmaker.stack-trial';
const name = 'probe';
await Bun.secrets.set({ service, name, value: 'dummy-' + Date.now() });
const got = await Bun.secrets.get({ service, name });
const deleted = await Bun.secrets.delete({ service, name });
const after = await Bun.secrets.get({ service, name });
console.log(JSON.stringify({ roundTrip: got?.startsWith('dummy-') ?? false, deleted, goneAfterDelete: after === null }));
