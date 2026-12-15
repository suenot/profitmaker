import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { performProxyRequest, ProxyResponseTooLargeError } from './proxy';

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/small') {
      res.end('{"ok":true}');
    } else if (req.url === '/declared-big') {
      const body = 'x'.repeat(2048);
      res.writeHead(200, { 'Content-Length': String(body.length) });
      res.end(body);
    } else if (req.url === '/chunked-big') {
      // No Content-Length: the size is only known as chunks arrive.
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
      for (let i = 0; i < 8; i += 1) res.write('y'.repeat(512));
      res.end();
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('proxy response size cap', () => {
  test('passes a response under the cap', async () => {
    const res = await performProxyRequest(`${base}/small`, 'GET', {}, undefined, 5000, undefined, undefined, 1024);
    expect(res.status).toBe(200);
    expect(res.text).toBe('{"ok":true}');
  });

  test('refuses a response whose Content-Length is over the cap', async () => {
    await expect(
      performProxyRequest(`${base}/declared-big`, 'GET', {}, undefined, 5000, undefined, undefined, 1024)
    ).rejects.toBeInstanceOf(ProxyResponseTooLargeError);
  });

  test('stops reading a chunked response once it passes the cap', async () => {
    await expect(
      performProxyRequest(`${base}/chunked-big`, 'GET', {}, undefined, 5000, undefined, undefined, 1024)
    ).rejects.toBeInstanceOf(ProxyResponseTooLargeError);
  });
});
