import { asTsUs, nowUs, type Order } from '@profitmaker/types/contract';
import { carriesClientOrderId, newClientOrderId } from './clientOrderId';
import { ContractError } from './errors';
import { placeAndFind } from './orderLookup';
import type { AccountRequest, MarketProvider, OrderRequest } from './provider';

/** An order is looked for among those placed since a minute before it was sent: the exchange's clock may be behind. */
const CLOCK_SKEW_US = 60_000_000;

/** Send one order through `p`, once. When the exchange does not answer, the order is looked for there. */
export async function placeOnce(p: MarketProvider, req: AccountRequest, order: OrderRequest): Promise<Order> {
  const { account } = p;
  if (!account?.placeOrder) throw ContractError.of('NOT_SUPPORTED', `provider ${p.id} cannot trade`);
  const place = (order: OrderRequest) => account.placeOrder!({ ...req, order });
  // Every order gets an id where the exchange keeps one: without it an order with no answer cannot be found.
  const id = order.client_order_id ?? newClientOrderId(req.exchange);
  if (!id) return place(order);
  const since_us = asTsUs(nowUs() - CLOCK_SKEW_US);
  // A trigger order waits in a list of its own on most exchanges, so it is not looked for.
  const canFind = account.findOrder && carriesClientOrderId(req.exchange) && order.trigger_price === undefined;
  return placeAndFind(
    () => place({ ...order, client_order_id: id }),
    canFind
      ? () =>
          account.findOrder!({
            ...req,
            symbol: order.symbol,
            client_order_id: id,
            since_us,
            ...(order.margin_mode ? { margin_mode: order.margin_mode } : {}),
          })
      : null,
  );
}
